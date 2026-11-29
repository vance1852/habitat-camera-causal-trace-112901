// 回放调试工具 CLI。
//   node replay.mjs [资料目录]          人类可读报告（默认 fixtures）
//   node replay.mjs [资料目录] --json   结构化 JSON 报告
import { readInput } from './input.mjs';
import { parseProgram } from './src/lang.mjs';
import { buildReport } from './src/report.mjs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const RELATION_LABEL = {
  guaranteed: '确定在先',
  possible: '两种次序都可能',
  impossible: '确定不成立',
  conflict: '证据冲突',
};
const BY_LABEL = {
  time: '时间证据',
  causal: '因果约束',
  'time+causal': '时间证据与因果约束共同',
  combined: '时间与因果联合约束',
};

function formatInterpretation(interp) {
  return `${interp.id}（${interp.source}）顺序 ${interp.order.join(' → ')}；${interp.note}`;
}

export function formatReport(report) {
  const out = [];
  for (const d of report.parseDiagnostics) {
    out.push(`[解析] 第 ${d.line} 行：${d.message}`);
  }
  for (const [edition, view] of Object.entries(report.editions)) {
    out.push(`\n=== 证据版本 ${edition} ===`);
    for (const d of view.diagnostics) {
      out.push(`  [${d.level}] ${d.message}`);
    }
    for (const comp of view.components) {
      const evs = comp.events
        .map(e => {
          const range = e.observedRange ? `[${e.observedRange.join(', ')}]` : '无记录';
          const rev = e.revisedBy ? `（版本 ${e.revisedBy} 修订）` : '';
          const seen = e.observed ? '' : '（未接到点位）';
          const blocked = e.queryable ? '' : '（冲突环上，暂不可查）';
          return `${e.id}@${e.site} ${range}${rev}${seen}${blocked}`;
        })
        .join('，');
      out.push(`  分量 ${comp.id}（${comp.sites.join('/')}）：${evs}`);
      for (const conflict of comp.conflicts) {
        out.push(`    ✗ 冲突：所有顺序均失效，涉及 ${conflict.events.join('、')}`);
        for (const c of conflict.constraints) {
          out.push(`      - ${c.from} ≺ ${c.to}　来源：${c.source}`);
        }
      }
    }
    for (const bp of view.breakpoints) {
      const quant = bp.on === 'possible' ? '存在合法顺序' : '所有合法顺序';
      out.push(`  断点 ${bp.name}（${quant}触发，条件 ${bp.condition}）：${bp.status} — ${bp.detail}`);
      if (bp.witness) out.push(`    见证 ${formatInterpretation(bp.witness)}`);
      if (bp.counterexample) out.push(`    反例 ${formatInterpretation(bp.counterexample)}`);
    }
    for (const rel of view.relations) {
      const by = rel.by ? `，依据：${BY_LABEL[rel.by]}` : '';
      out.push(`  关系 ${rel.from} ≺ ${rel.to}：${RELATION_LABEL[rel.state]}${by}`);
    }
    for (const s of view.suggestions) {
      out.push(`  → 建议：${s.reason}`);
    }
  }
  for (const prior of report.priors) {
    out.push(`\n=== 复验讨论 ${prior.id}（断点 ${prior.rule}，当时版本 ${prior.premises.edition}） ===`);
    out.push(`  当时前提快照：${prior.premises.events.map(e => `${e.id}[${e.observedRange?.join(',')}]`).join('，')}`);
    for (const outcome of prior.outcomes) {
      out.push(
        `  版本 ${outcome.edition}：顺序${outcome.orderLegal ? '仍合法' : '不再合法'}，结论 ${outcome.verdict} — ${outcome.detail}`,
      );
      for (const v of outcome.violations ?? []) {
        out.push(`    违例：${v.from} ≺ ${v.to}　来源：${v.source}`);
      }
      if (outcome.witness) out.push(`    见证 ${formatInterpretation(outcome.witness)}`);
      if (outcome.counterexample) out.push(`    反例 ${formatInterpretation(outcome.counterexample)}`);
    }
  }
  return out.join('\n');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2);
  const json = args.includes('--json');
  const folder = args.find(a => a !== '--json') ?? 'fixtures';
  const { source, records } = await readInput(folder);
  const program = parseProgram(source.toString('utf8'));
  const report = buildReport(records, program);
  console.log(json ? JSON.stringify(report, null, 2) : formatReport(report));
}
