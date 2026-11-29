// 回放引擎：把某一证据版本（edition）下的现场记录与规程声明
// 编译为偏序约束图，求合法回放（线性扩展），评估断点，复验既往讨论。
//
// 交换约定（见 README）：
//   - 事件区间为闭区间 [lo, hi]；before 为严格先于。
//   - hi_a < lo_b 时时间证据强制 a≺b；端点相接（hi_a == lo_b）不构成强制。
//   - card 只证明有向先后，不提供绝对时刻。
//   - 解释性回放只携带位置，绝不把推得时刻写成照片真实时间。

// ---------- 版本化证据 ----------

// 应用 edition 及之前的全部变更，得到该版本下可见的现场记录。
export function eventsAsOf(records, edition) {
  const ranges = new Map();
  for (const e of records.events ?? []) {
    ranges.set(e.id, { range: e.range.slice(), revisedBy: null });
  }
  for (const change of records.changes ?? []) {
    if (change.edition > edition) continue;
    if (change.event && change.range && ranges.has(change.event)) {
      ranges.set(change.event, { range: change.range.slice(), revisedBy: change.edition });
    }
  }
  const byId = new Map();
  for (const e of records.events ?? []) {
    const r = ranges.get(e.id);
    byId.set(e.id, {
      id: e.id,
      site: e.site,
      range: r.range,
      revisedBy: r.revisedBy,
      observed: true, // 现场记录中实际可见
    });
  }
  return byId;
}

// 该版本下生效的借调卡/抄录约束（来自 records.changes）。
export function cardsAsOf(records, edition) {
  return (records.changes ?? [])
    .filter(c => c.edition <= edition && c.card)
    .map(c => ({ id: c.card, before: c.before, after: c.after, edition: c.edition }));
}

// ---------- 约束图 ----------

function edgeLabel(edge) {
  switch (edge.kind) {
    case 'sequence':
      return `单设备序列 site ${edge.site}（第 ${edge.line} 行）`;
    case 'pair':
      return `跨设备配对 ${edge.id}（第 ${edge.line} 行）`;
    case 'card':
      return `抄录卡 ${edge.id}（版本 ${edge.edition} 补入）`;
    case 'time':
      return `时间证据 ${edge.from}∈[${edge.fromRange}] 全早于 ${edge.to}∈[${edge.toRange}]`;
    default:
      return edge.kind;
  }
}

// 解析事件引用：优先限定形式 点位.事件，bare id 在记录与声明中唯一时解析。
function resolveRef(ref, eventsById, program) {
  if (ref.site) return { id: ref.event, site: ref.site, known: eventsById.has(ref.event) };
  if (eventsById.has(ref.event)) return { id: ref.event, site: eventsById.get(ref.event).site, known: true };
  // 记录中缺失：查规程声明的点位
  for (const site of program.sites) {
    for (const chain of site.chains) {
      if (chain.events.includes(ref.event)) {
        return { id: ref.event, site: site.name, known: false };
      }
    }
  }
  return { id: ref.event, site: null, known: false };
}

// 构建某一版本下的约束模型。缺点位、未知引用只记局部诊断，不中断编译。
export function buildModel(records, program, edition) {
  const eventsById = eventsAsOf(records, edition);
  const diagnostics = [];

  // 规程声明了但记录未接到的点位/事件：保留为未观测节点，因果约束仍生效。
  const ensureEvent = (id, site) => {
    if (!eventsById.has(id)) {
      eventsById.set(id, { id, site, range: null, revisedBy: null, observed: false });
      diagnostics.push({
        level: 'missing',
        message: `点位未接到记录：${site ?? '?'} 的事件 ${id}，仅按因果约束参与回放`,
      });
    }
    return eventsById.get(id);
  };

  const causalEdges = [];
  for (const site of program.sites) {
    for (const chain of site.chains) {
      for (let i = 0; i + 1 < chain.events.length; i++) {
        const a = chain.events[i];
        const b = chain.events[i + 1];
        ensureEvent(a, site.name);
        ensureEvent(b, site.name);
        causalEdges.push({ kind: 'sequence', from: a, to: b, site: site.name, line: chain.line });
      }
    }
  }
  for (const pair of program.pairs) {
    const before = resolveRef(pair.before, eventsById, program);
    const after = resolveRef(pair.after, eventsById, program);
    if (before.site) ensureEvent(before.id, before.site);
    if (after.site) ensureEvent(after.id, after.site);
    if (!before.site || !after.site) {
      diagnostics.push({
        level: 'unknown-ref',
        message: `配对 ${pair.id}（第 ${pair.line} 行）引用了未知事件，已跳过该约束`,
      });
      continue;
    }
    causalEdges.push({ kind: 'pair', id: pair.id, from: before.id, to: after.id, line: pair.line });
  }
  for (const card of cardsAsOf(records, edition)) {
    if (!eventsById.has(card.before) || !eventsById.has(card.after)) {
      diagnostics.push({
        level: 'unknown-ref',
        message: `抄录卡 ${card.id} 引用了未知事件，已跳过该约束`,
      });
      continue;
    }
    causalEdges.push({ kind: 'card', id: card.id, from: card.before, to: card.after, edition: card.edition });
  }

  // 时间证据边：闭区间 + 严格先于 ⟹ hi_a < lo_b 才强制。
  const timeEdges = [];
  const observed = [...eventsById.values()].filter(e => e.observed && e.range);
  for (let i = 0; i < observed.length; i++) {
    for (let j = 0; j < observed.length; j++) {
      if (i === j) continue;
      const a = observed[i];
      const b = observed[j];
      if (a.range[1] < b.range[0]) {
        timeEdges.push({
          kind: 'time',
          from: a.id,
          to: b.id,
          fromRange: a.range.join(','),
          toRange: b.range.join(','),
        });
      }
    }
  }

  const edges = [...causalEdges, ...timeEdges].map(e => ({ ...e, label: edgeLabel(e) }));

  // 连通分量（弱连通）：冲突与求值都按分量隔离，互不波及。
  const ids = [...eventsById.keys()];
  const parent = new Map(ids.map(id => [id, id]));
  const find = x => {
    while (parent.get(x) !== x) {
      parent.set(x, parent.get(parent.get(x)));
      x = parent.get(x);
    }
    return x;
  };
  const union = (a, b) => parent.set(find(a), find(b));
  for (const e of edges) {
    if (parent.has(e.from) && parent.has(e.to)) union(e.from, e.to);
  }
  const compMap = new Map();
  for (const id of ids) {
    const root = find(id);
    if (!compMap.has(root)) compMap.set(root, []);
    compMap.get(root).push(id);
  }

  const components = [...compMap.values()].map((members, index) => {
    const compEdges = edges.filter(e => members.includes(e.from) && members.includes(e.to));
    const conflicts = findConflicts(members, compEdges);
    // 冲突隔离：只有环上的事件不可查；分量内其余事件在剔除环后仍可回放，
    // 一个点位的冲突不波及其他有独立证据的相机线。
    const conflictEvents = new Set(conflicts.flatMap(c => c.events));
    const queryMembers = members.filter(m => !conflictEvents.has(m));
    const comp = {
      id: `C${index + 1}`,
      members: members.sort(),
      sites: [...new Set(members.map(m => eventsById.get(m).site).filter(Boolean))].sort(),
      edges: compEdges,
      conflicts,
      conflictEvents,
      queryView: {
        members: queryMembers,
        edges: compEdges.filter(e => !conflictEvents.has(e.from) && !conflictEvents.has(e.to)),
      },
    };
    comp.acyclic = conflicts.length === 0;
    return comp;
  });

  return { edition, eventsById, causalEdges, timeEdges, edges, components, diagnostics };
}

// 环检测：SCC（Tarjan），报告环上每条边及其来源，定位使所有顺序失效的约束。
function findConflicts(members, edges) {
  const adj = new Map(members.map(m => [m, []]));
  for (const e of edges) adj.get(e.from)?.push(e);

  const indexOf = new Map();
  const low = new Map();
  const onStack = new Set();
  const stack = [];
  let counter = 0;
  const sccs = [];

  function strongconnect(v) {
    indexOf.set(v, counter);
    low.set(v, counter);
    counter++;
    stack.push(v);
    onStack.add(v);
    for (const e of adj.get(v) ?? []) {
      const w = e.to;
      if (!indexOf.has(w)) {
        strongconnect(w);
        low.set(v, Math.min(low.get(v), low.get(w)));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v), indexOf.get(w)));
      }
    }
    if (low.get(v) === indexOf.get(v)) {
      const scc = [];
      let w;
      do {
        w = stack.pop();
        onStack.delete(w);
        scc.push(w);
      } while (w !== v);
      if (scc.length > 1) sccs.push(scc);
    }
  }
  for (const v of members) if (!indexOf.has(v)) strongconnect(v);

  // 自环（同一事件的先后约束自相矛盾）
  for (const e of edges) {
    if (e.from === e.to) sccs.push([e.from]);
  }

  return sccs.map(scc => {
    const inScc = new Set(scc);
    const cycleEdges = edges.filter(e => inScc.has(e.from) && inScc.has(e.to));
    return {
      events: scc.sort(),
      constraints: cycleEdges.map(e => ({ from: e.from, to: e.to, kind: e.kind, source: e.label })),
    };
  });
}

// ---------- 求解：线性扩展 ----------

// 枚举一个无环分量的全部合法回放（带回溯的 Kahn；上限防御组合爆炸）。
export function linearExtensions(members, edges, limit = 100000) {
  const preds = new Map(members.map(m => [m, new Set()]));
  for (const e of edges) {
    if (e.from !== e.to) preds.get(e.to)?.add(e.from);
  }
  const results = [];
  const order = [];
  const placed = new Set();
  const remaining = new Set(members);

  function backtrack() {
    if (results.length >= limit) return;
    if (remaining.size === 0) {
      results.push(order.slice());
      return;
    }
    const ready = [...remaining].filter(m => [...preds.get(m)].every(p => placed.has(p))).sort();
    for (const m of ready) {
      remaining.delete(m);
      placed.add(m);
      order.push(m);
      backtrack();
      order.pop();
      placed.delete(m);
      remaining.add(m);
      if (results.length >= limit) return;
    }
  }
  backtrack();
  return results;
}

// ---------- 关系判定与证据归属 ----------

function reachableMap(members, edges) {
  const adj = new Map(members.map(m => [m, []]));
  for (const e of edges) adj.get(e.from)?.push(e.to);
  const reach = new Map();
  for (const m of members) {
    const seen = new Set();
    const queue = [m];
    while (queue.length) {
      const v = queue.shift();
      for (const w of adj.get(v) ?? []) {
        if (!seen.has(w)) {
          seen.add(w);
          queue.push(w);
        }
      }
    }
    reach.set(m, seen);
  }
  return reach;
}

// 判定 a≺b 在当前证据下的状态，并区分来自时间证据还是因果约束。
// 返回 { state, by }；state ∈ guaranteed|possible|impossible|conflict。
export function explainRelation(component, a, b) {
  if (component.conflictEvents?.has(a) || component.conflictEvents?.has(b)) {
    return { state: 'conflict', by: null };
  }
  const view = component.queryView ?? component;
  const timeEdges = view.edges.filter(e => e.kind === 'time');
  const causalEdges = view.edges.filter(e => e.kind !== 'time');
  const all = reachableMap(view.members, view.edges);
  const time = reachableMap(view.members, timeEdges);
  const causal = reachableMap(view.members, causalEdges);

  const guaranteedAll = all.get(a)?.has(b) ?? false;
  const byTime = time.get(a)?.has(b) ?? false;
  const byCausal = causal.get(a)?.has(b) ?? false;
  const reverseGuaranteed = all.get(b)?.has(a) ?? false;

  if (guaranteedAll) {
    const by = byTime && byCausal ? 'time+causal' : byTime ? 'time' : byCausal ? 'causal' : 'combined';
    return { state: 'guaranteed', by };
  }
  if (reverseGuaranteed) return { state: 'impossible', by: null };
  return { state: 'possible', by: null };
}

// ---------- 断点评估 ----------

// 断点条件：window（after X before Y）与 path（from X to Y）在当前语义下
// 都归结为次序谓词 X≺Y；量词区分 存在（possible）/ 所有（guaranteed）合法回放。
function conditionHolds(cond, order) {
  const pos = new Map(order.map((id, i) => [id, i]));
  return pos.get(cond.fromId) < pos.get(cond.toId);
}

let interpretationSeq = 0;
// 解释性回放：独立命名空间，只含位置，绝不写绝对时刻。
export function asInterpretation(order, context) {
  interpretationSeq += 1;
  return {
    id: `interp#${interpretationSeq}`,
    source: 'interpretation',
    context,
    order: order.slice(),
    positions: Object.fromEntries(order.map((id, i) => [id, i + 1])),
    note: '回放位置是重新排列的解释，不代表照片真实时刻',
  };
}

export function evaluateBreak(breakDecl, model, program) {
  const from = resolveRef(breakDecl.from, model.eventsById, program);
  const to = resolveRef(breakDecl.to, model.eventsById, program);
  const cond = { fromId: from.id, toId: to.id };
  const decl = {
    name: breakDecl.name,
    form: breakDecl.form,
    on: breakDecl.on,
    line: breakDecl.line,
    condition: `${from.id} ≺ ${to.id}`,
  };
  if (!model.eventsById.has(from.id) || !model.eventsById.has(to.id)) {
    return { ...decl, status: 'unknown-ref', detail: '断点引用了未知事件，未评估' };
  }
  const component = model.components.find(
    c => c.members.includes(from.id) && c.members.includes(to.id),
  );
  if (!component) {
    // 两个事件无约束相连：各自为独立分量，次序完全自由。
    const free = { id: 'free', members: [from.id, to.id].sort(), edges: [], acyclic: true, conflicts: [] };
    return finishBreak(decl, breakDecl, cond, free);
  }
  if (component.conflictEvents.has(from.id) || component.conflictEvents.has(to.id)) {
    return {
      ...decl,
      status: 'blocked',
      component: component.id,
      detail: `条件涉及冲突环上的事件，该环内约束互相矛盾，见编译诊断`,
    };
  }
  // 在剔除冲突环的查询视图上评估，环外事件的回放不受环内矛盾波及。
  const view = { id: component.id, ...component.queryView };
  return finishBreak(decl, breakDecl, cond, view);
}

function finishBreak(decl, breakDecl, cond, component) {
  const orders = linearExtensions(component.members, component.edges);
  const satisfying = orders.filter(o => conditionHolds(cond, o));
  const relation = explainRelation(component, cond.fromId, cond.toId);
  const base = { ...decl, component: component.id ?? 'free', relation };

  if (breakDecl.on === 'possible') {
    if (satisfying.length > 0) {
      return {
        ...base,
        status: 'fires',
        detail: `存在 ${satisfying.length}/${orders.length} 条合法回放触发`,
        witness: asInterpretation(satisfying[0], `break ${breakDecl.name}`),
      };
    }
    return {
      ...base,
      status: 'silent',
      detail: '没有任何合法回放满足条件',
      sample: orders.length
        ? asInterpretation(orders[0], `break ${breakDecl.name} 的合法回放样例`)
        : undefined,
    };
  }
  // guaranteed
  const violating = orders.filter(o => !conditionHolds(cond, o));
  if (violating.length === 0) {
    return {
      ...base,
      status: 'fires',
      detail: `全部 ${orders.length} 条合法回放都满足条件`,
    };
  }
  return {
    ...base,
    status: 'silent',
    detail: `存在 ${violating.length}/${orders.length} 条合法回放不满足条件`,
    counterexample: asInterpretation(violating[0], `break ${breakDecl.name} 反例`),
  };
}

// ---------- 既往讨论复验 ----------

// 检查一段观察顺序在某一版本下是否仍然合法，返回违例约束（含来源）。
export function checkOrder(order, model) {
  const pos = new Map(order.map((id, i) => [id, i]));
  const violations = [];
  for (const e of model.edges) {
    if (pos.has(e.from) && pos.has(e.to) && pos.get(e.from) >= pos.get(e.to)) {
      violations.push({ from: e.from, to: e.to, kind: e.kind, source: e.label });
    }
  }
  const unknown = order.filter(id => !model.eventsById.has(id));
  return { legal: violations.length === 0 && unknown.length === 0, violations, unknown };
}

// 复验一条既往讨论：保留当时前提快照，在新版本下寻找合法反例或确认仍成立。
export function verifyPrior(prior, program, records, editions) {
  const breakDecl = program.breaks.find(b => b.name === prior.rule);
  const premisesModel = buildModel(records, program, prior.edition);
  const premises = {
    edition: prior.edition,
    events: [...premisesModel.eventsById.values()]
      .filter(e => e.observed)
      .map(e => ({ id: e.id, site: e.site, observedRange: e.range, revisedBy: e.revisedBy })),
    constraints: premisesModel.causalEdges.map(e => ({ from: e.from, to: e.to, source: e.label })),
    note: '讨论当时可见的现场记录与前提（快照保留，不随后续版本改写）',
  };

  const outcomes = editions
    .filter(ed => ed >= prior.edition)
    .map(edition => {
      const model = buildModel(records, program, edition);
      const orderCheck = checkOrder(prior.order, model);
      const result = {
        edition,
        orderLegal: orderCheck.legal,
        violations: orderCheck.violations,
      };
      if (!breakDecl) {
        result.verdict = orderCheck.legal ? 'order-holds' : 'order-broken';
        result.detail = `规程中没有名为 ${prior.rule} 的断点，仅核对顺序`;
        return result;
      }
      const evaluation = evaluateBreak(breakDecl, model, program);
      result.breakpoint = { name: breakDecl.name, on: breakDecl.on, status: evaluation.status };
      if (evaluation.status === 'blocked') {
        result.verdict = 'blocked';
        result.detail = '约束冲突使该断点不可评估，见编译诊断';
      } else if (evaluation.status === 'fires') {
        result.verdict = 'confirmed';
        result.detail = '断点在当前证据下仍然成立';
        if (evaluation.witness) result.witness = evaluation.witness;
        // 若原顺序仍合法且满足条件，直接以原顺序为证。
        const from = resolveRef(breakDecl.from, model.eventsById, program);
        const to = resolveRef(breakDecl.to, model.eventsById, program);
        if (orderCheck.legal && conditionHolds({ fromId: from.id, toId: to.id }, prior.order)) {
          result.witness = asInterpretation(prior.order, `讨论 ${prior.id} 原顺序`);
        }
      } else {
        // silent：给出合法反例（guaranteed 型）或合法回放样例（possible 型不可达成）。
        result.verdict = 'refuted';
        if (evaluation.counterexample) {
          result.counterexample = evaluation.counterexample;
          result.detail = '找到合法反例：存在不满足条件的回放';
        } else {
          result.detail = '条件在当前证据下不可达成（所有合法回放均违反）';
          if (evaluation.sample) result.counterexample = evaluation.sample;
        }
      }
      return result;
    });

  return { id: prior.id, rule: prior.rule, premises, outcomes };
}

// ---------- 证据补强建议 ----------

// 根据冲突环与变更覆盖记录，建议下一步去哪个观察点找证据。
export function suggestNext(records, model) {
  const suggestions = [];
  const coverage = records.changedCoverage ?? [];
  for (const comp of model.components) {
    for (const conflict of comp.conflicts) {
      const involved = new Set(conflict.events);
      const sites = new Set(
        conflict.events.map(id => model.eventsById.get(id)?.site).filter(Boolean),
      );
      for (const cov of coverage) {
        if (cov.edition <= model.edition && involved.has(cov.event)) {
          suggestions.push({
            site: cov.site,
            event: cov.event,
            reason: `${cov.event} 在版本 ${cov.edition} 有 ${cov.type}，与冲突环相关，建议到 ${cov.site} 核对原始记录`,
          });
          sites.delete(cov.site);
        }
      }
      for (const site of sites) {
        suggestions.push({
          site,
          event: null,
          reason: `冲突环涉及点位 ${site}，建议到该点补查借调卡或抄录编号`,
        });
      }
    }
  }
  return suggestions;
}
