// 报告装配：跨版本评估规程与记录，产出结构化结论。
// 观测记录（field-record）与解释性回放（interpretation）分属不同命名空间。
import {
  buildModel,
  evaluateBreak,
  explainRelation,
  suggestNext,
  verifyPrior,
} from './engine.mjs';

export function buildReport(records, program, sourceName = 'program.txt') {
  const editions = (records.asOf?.length ? records.asOf : [1]).slice().sort((a, b) => a - b);
  const report = {
    source: sourceName,
    parseDiagnostics: program.diagnostics,
    editions: {},
  };

  for (const edition of editions) {
    const model = buildModel(records, program, edition);

    const components = model.components.map(comp => ({
      id: comp.id,
      sites: comp.sites,
      events: comp.members.map(id => {
        const e = model.eventsById.get(id);
        return {
          id: e.id,
          site: e.site,
          source: 'field-record',
          observed: e.observed,
          observedRange: e.range,
          revisedBy: e.revisedBy,
          queryable: !comp.conflictEvents.has(id),
        };
      }),
      status: comp.acyclic ? 'ok' : 'conflict',
      conflicts: comp.conflicts,
    }));

    const breakpoints = program.breaks.map(b => evaluateBreak(b, model, program));

    // 关键关系判定：断点与既往讨论涉及的事件对，标明时间证据或因果约束。
    const relations = [];
    for (const b of program.breaks) {
      const fromId = b.from.event;
      const toId = b.to.event;
      const comp = model.components.find(c => c.members.includes(fromId) && c.members.includes(toId));
      if (comp) {
        relations.push({ from: fromId, to: toId, ...explainRelation(comp, fromId, toId) });
      }
    }

    report.editions[edition] = {
      components,
      breakpoints,
      relations,
      diagnostics: model.diagnostics,
      suggestions: suggestNext(records, model),
    };
  }

  report.priors = (records.prior ?? []).map(p => verifyPrior(p, program, records, editions));
  return report;
}
