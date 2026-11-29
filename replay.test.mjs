import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, cp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readInput } from './input.mjs';
import { parseProgram } from './src/lang.mjs';
import { buildModel, explainRelation, checkOrder } from './src/engine.mjs';
import { buildReport } from './src/report.mjs';
import { sealFolder } from './new-round.mjs';

const run = promisify(execFile);

async function loadFixture() {
  const { source, records } = await readInput('fixtures');
  const program = parseProgram(source.toString('utf8'));
  return { records, program };
}

test('解析规程：单设备序列、跨设备配对、断点量词', async () => {
  const { program } = await loadFixture();
  assert.equal(program.diagnostics.length, 0);
  assert.deepEqual(
    program.sites.map(s => [s.name, s.chains.map(c => c.events)]),
    [
      ['east', [['e1', 'e2']]],
      ['west', [['w1', 'w2']]],
    ],
  );
  assert.deepEqual(program.pairs.map(p => [p.id, p.before.event, p.after.event]), [['card4', 'e1', 'w2']]);
  assert.deepEqual(
    program.breaks.map(b => [b.name, b.form, b.on]),
    [
      ['found', 'window', 'possible'],
      ['paired', 'path', 'guaranteed'],
    ],
  );
});

test('解析容错：单行出错只记诊断，不影响其余声明', () => {
  const program = parseProgram('site a sequence x -> y\n这不是声明\npair c1: x before z\n');
  assert.equal(program.diagnostics.length, 1);
  assert.equal(program.diagnostics[0].line, 2);
  assert.equal(program.sites.length, 1);
  assert.equal(program.pairs.length, 1);
});

test('确定的先后区分时间证据与因果约束', async () => {
  const { records, program } = await loadFixture();
  const model1 = buildModel(records, program, 1);
  const comp1 = model1.components.find(c => c.members.includes('e1'));
  // e1≺w2：区间 [1,4]<[7,12] 与配对 card4 同时成立
  assert.deepEqual(explainRelation(comp1, 'e1', 'w2'), { state: 'guaranteed', by: 'time+causal' });
  // e2≺w2：版本 1 区间相接/相交，两种次序都可能
  assert.deepEqual(explainRelation(comp1, 'e2', 'w2'), { state: 'possible', by: null });

  const model2 = buildModel(records, program, 2);
  const comp2 = model2.components.find(c => c.members.includes('e2'));
  // 版本 2 抄录卡 card7 强制 w2≺e2，纯因果
  assert.deepEqual(explainRelation(comp2, 'w2', 'e2'), { state: 'guaranteed', by: 'causal' });
  assert.deepEqual(explainRelation(comp2, 'e2', 'w2'), { state: 'impossible', by: null });
});

test('闭区间端点相接不构成时间强制', () => {
  const records = { events: [
    { id: 'a', site: 's', range: [1, 2] },
    { id: 'b', site: 's', range: [2, 3] },
  ] };
  const program = parseProgram('site s\n');
  const model = buildModel(records, program, 1);
  assert.equal(model.timeEdges.length, 0);
  const comp = model.components.find(c => c.members.includes('a'));
  assert.deepEqual(explainRelation(comp, 'a', 'b'), { state: 'possible', by: null });
});

test('断点量词：possible 看存在，guaranteed 看所有', async () => {
  const { records, program } = await loadFixture();
  const report = buildReport(records, program);
  const ed1 = report.editions[1];
  assert.equal(ed1.breakpoints.find(b => b.name === 'found').status, 'fires');
  assert.equal(ed1.breakpoints.find(b => b.name === 'paired').status, 'fires');
  // 版本 2：card7 使 e2≺w2 不可达成 → possible 断点沉寂
  const ed2 = report.editions[2];
  assert.equal(ed2.breakpoints.find(b => b.name === 'found').status, 'silent');
  assert.equal(ed2.breakpoints.find(b => b.name === 'paired').status, 'fires');
});

test('guaranteed 断点被一条合法反例击破', () => {
  const records = { events: [
    { id: 'a', site: 's', range: [1, 5] },
    { id: 'b', site: 't', range: [2, 9] },
  ] };
  const program = parseProgram('site s\nsite t\nbreak g from s.a to t.b on guaranteed\n');
  const report = buildReport(records, program);
  const bp = report.editions[1].breakpoints[0];
  assert.equal(bp.status, 'silent');
  assert.equal(bp.counterexample.source, 'interpretation');
  assert.ok(bp.counterexample.order.indexOf('b') < bp.counterexample.order.indexOf('a'));
});

test('编译诊断定位使所有顺序失效的约束来源', async () => {
  const { records, program } = await loadFixture();
  const report = buildReport(records, program);
  const ed3 = report.editions[3];
  const comp = ed3.components.find(c => c.status === 'conflict');
  assert.ok(comp, '版本 3 应出现冲突分量');
  const conflict = comp.conflicts[0];
  assert.deepEqual(conflict.events, ['e2', 'w2']);
  const sources = conflict.constraints.map(c => c.source).join('\n');
  assert.match(sources, /card7/); // 抄录卡
  assert.match(sources, /时间证据/); // 时钟修订后的区间
  // 建议指向变更覆盖记录的点位
  assert.ok(ed3.suggestions.some(s => s.site === 'west' && s.event === 'w2'));
});

test('冲突隔离：环外事件与独立相机线仍可查', async () => {
  const { records, program } = await loadFixture();
  const report = buildReport(records, program);
  const ed3 = report.editions[3];
  const comp = ed3.components.find(c => c.status === 'conflict');
  const byId = Object.fromEntries(comp.events.map(e => [e.id, e]));
  assert.equal(byId.e2.queryable, false);
  assert.equal(byId.w2.queryable, false);
  assert.equal(byId.e1.queryable, true);
  assert.equal(byId.w1.queryable, true);
  assert.equal(byId.s1.queryable, true); // 对照点位 south 不受波及
});

test('未接到一个点位不让其他相机线不可查', () => {
  // 规程声明了 north，但记录里没有 north 的任何事件
  const records = { events: [
    { id: 'e1', site: 'east', range: [1, 4] },
    { id: 'e2', site: 'east', range: [5, 9] },
  ] };
  const program = parseProgram(
    'site east sequence e1 -> e2\nsite north sequence n1 -> n2\nbreak k from east.e1 to east.e2 on guaranteed\n',
  );
  const report = buildReport(records, program);
  const ed = report.editions[1];
  assert.ok(ed.diagnostics.some(d => d.level === 'missing' && /n1/.test(d.message)));
  // east 的断点照常评估
  assert.equal(ed.breakpoints[0].status, 'fires');
  // north 的事件以未观测身份保留在分量中
  const north = ed.components.find(c => c.sites.includes('north'));
  assert.ok(north.events.every(e => e.observed === false));
});

test('复验：保留当时前提，寻找合法反例或确认仍成立', async () => {
  const { records, program } = await loadFixture();
  const report = buildReport(records, program);
  const prior = report.priors.find(p => p.id === 'talk7');
  // 前提快照保留版本 1 的区间，不随后续时钟修订改写
  const w2 = prior.premises.events.find(e => e.id === 'w2');
  assert.deepEqual(w2.observedRange, [7, 12]);
  assert.equal(prior.premises.edition, 1);

  const [o1, o2, o3] = prior.outcomes;
  // 版本 1：原顺序合法，断点仍成立，以原顺序为证
  assert.equal(o1.verdict, 'confirmed');
  assert.equal(o1.orderLegal, true);
  assert.deepEqual(o1.witness.order, ['e1', 'w1', 'e2', 'w2']);
  // 版本 2：card7 使原顺序不再合法，给出合法回放样例作为反证
  assert.equal(o2.verdict, 'refuted');
  assert.equal(o2.orderLegal, false);
  assert.ok(o2.violations.some(v => /card7/.test(v.source)));
  assert.equal(o2.counterexample.source, 'interpretation');
  assert.ok(
    o2.counterexample.order.indexOf('w2') < o2.counterexample.order.indexOf('e2'),
    '反例中 w2 在 e2 前',
  );
  // 版本 3：冲突环使断点不可评估
  assert.equal(o3.verdict, 'blocked');
});

test('观测记录与解释性回放使用不同标识，推得位置不写成真实时刻', async () => {
  const { records, program } = await loadFixture();
  const report = buildReport(records, program);
  for (const view of Object.values(report.editions)) {
    for (const comp of view.components) {
      for (const e of comp.events) {
        assert.equal(e.source, 'field-record');
        assert.ok(!('positions' in e), '观测记录不携带回放位置');
      }
    }
    for (const bp of view.breakpoints) {
      for (const interp of [bp.witness, bp.counterexample, bp.sample].filter(Boolean)) {
        assert.equal(interp.source, 'interpretation');
        assert.match(interp.id, /^interp#/);
        assert.ok(!('time' in interp) && !('range' in interp), '解释不写绝对时刻');
        assert.match(interp.note, /不代表照片真实时刻/);
      }
    }
  }
});

test('小组可输入另一轮合成记录并检查提出的观察顺序', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'replay-round-'));
  try {
    await cp('fixtures', dir, { recursive: true });
    // 另一轮记录：补到一张新抄录卡 card9（w1 在 e2 前），并提出新讨论顺序
    const records = JSON.parse(await readInput('fixtures').then(r => JSON.stringify(r.records)));
    records.changes.push({ edition: 2, card: 'card9', before: 'w1', after: 'e2' });
    records.prior.push({ id: 'talk8', edition: 2, order: ['e1', 'w1', 'w2', 'e2'], rule: 'paired' });
    await writeFile(join(dir, 'records.json'), JSON.stringify(records, null, 2));
    await sealFolder(dir); // 重算清单，完成封存

    const { stdout } = await run(process.execPath, ['replay.mjs', dir, '--json']);
    const report = JSON.parse(stdout);
    const talk8 = report.priors.find(p => p.id === 'talk8');
    assert.equal(talk8.outcomes[0].edition, 2);
    assert.equal(talk8.outcomes[0].orderLegal, true, '新顺序在版本 2 应合法');
    assert.equal(talk8.outcomes[0].verdict, 'confirmed');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('checkOrder 只报告违例约束及其来源', async () => {
  const { records, program } = await loadFixture();
  const model2 = buildModel(records, program, 2);
  const check = checkOrder(['e1', 'w1', 'e2', 'w2'], model2);
  assert.equal(check.legal, false);
  assert.deepEqual(
    check.violations.map(v => [v.from, v.to, v.kind]),
    [['w2', 'e2', 'card']],
  );
});
