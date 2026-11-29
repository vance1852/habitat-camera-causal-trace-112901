// 回放规程源语言解析器。
// 行式语法（# 起为注释，空行忽略）：
//   site <点位> sequence <事件> (-> <事件>)+     单设备有序
//   site <点位>                                  只声明点位
//   pair <编号>: <事件> before <事件>            跨设备配对（借调卡/抄录编号）
//   break <名> after <点位.事件> before <点位.事件> on (possible|guaranteed)
//   break <名> from <点位.事件> to <点位.事件> on (possible|guaranteed)
// 事件引用可写 bare id（须在记录中唯一）或 点位.事件 限定形式。
// 解析容错：单行出错只记诊断，不影响其他行。

const LINE_PATTERNS = [
  {
    kind: 'site-sequence',
    re: /^site\s+(\S+)\s+sequence\s+(\S+(?:\s*->\s*\S+)+)\s*$/,
  },
  { kind: 'site', re: /^site\s+(\S+)\s*$/ },
  {
    kind: 'pair',
    re: /^pair\s+(\S+)\s*:\s*(\S+)\s+before\s+(\S+)\s*$/,
  },
  {
    kind: 'break-window',
    re: /^break\s+(\S+)\s+after\s+(\S+)\s+before\s+(\S+)\s+on\s+(possible|guaranteed)\s*$/,
  },
  {
    kind: 'break-path',
    re: /^break\s+(\S+)\s+from\s+(\S+)\s+to\s+(\S+)\s+on\s+(possible|guaranteed)\s*$/,
  },
];

export function splitRef(text) {
  const dot = text.indexOf('.');
  if (dot === -1) return { event: text, site: null };
  return { site: text.slice(0, dot), event: text.slice(dot + 1) };
}

export function parseProgram(source) {
  const program = {
    sites: [], // {name, chains: [[ev...]], line}
    pairs: [], // {id, before, after, line}  before/after 为 splitRef 结果
    breaks: [], // {name, form: 'window'|'path', from, to, on, line}
    diagnostics: [], // {line, message}
  };
  const siteByName = new Map();

  const lines = String(source).split(/\r?\n/);
  lines.forEach((raw, index) => {
    const lineNo = index + 1;
    const text = raw.replace(/#.*$/, '').trim();
    if (!text) return;

    const matched = LINE_PATTERNS.map(p => ({ kind: p.kind, m: text.match(p.re) })).find(x => x.m);
    if (!matched) {
      program.diagnostics.push({ line: lineNo, message: `无法解析的声明: ${text}` });
      return;
    }
    const m = matched.m;
    switch (matched.kind) {
      case 'site-sequence': {
        const name = m[1];
        const chain = m[2].split('->').map(s => s.trim());
        if (chain.length < 2) {
          program.diagnostics.push({ line: lineNo, message: 'sequence 至少需要两个事件' });
          return;
        }
        let site = siteByName.get(name);
        if (!site) {
          site = { name, chains: [], line: lineNo };
          siteByName.set(name, site);
          program.sites.push(site);
        }
        site.chains.push({ events: chain, line: lineNo });
        return;
      }
      case 'site': {
        const name = m[1];
        if (!siteByName.has(name)) {
          const site = { name, chains: [], line: lineNo };
          siteByName.set(name, site);
          program.sites.push(site);
        }
        return;
      }
      case 'pair': {
        program.pairs.push({ id: m[1], before: splitRef(m[2]), after: splitRef(m[3]), line: lineNo });
        return;
      }
      case 'break-window': {
        program.breaks.push({
          name: m[1],
          form: 'window',
          from: splitRef(m[2]),
          to: splitRef(m[3]),
          on: m[4],
          line: lineNo,
        });
        return;
      }
      case 'break-path': {
        program.breaks.push({
          name: m[1],
          form: 'path',
          from: splitRef(m[2]),
          to: splitRef(m[3]),
          on: m[4],
          line: lineNo,
        });
        return;
      }
    }
  });
  return program;
}
