// 小型 JSON schema 驗證器（零依賴）。支援：type、enum、required、properties、
// additionalProperties（boolean 或 schema）、items、minItems、minimum、pattern。
export function validate(schema, value, path = '$') {
  const errs = [];
  const fail = (m) => errs.push(`${path}: ${m}`);
  if (schema.enum && !schema.enum.includes(value)) { fail(`不在列舉內：${JSON.stringify(value)}`); return errs; }
  const t = schema.type;
  if (t) {
    const ok = t === 'array' ? Array.isArray(value)
      : t === 'object' ? value !== null && typeof value === 'object' && !Array.isArray(value)
        : t === 'integer' ? Number.isInteger(value)
          : typeof value === t;
    if (!ok) { fail(`型別應為 ${t}`); return errs; }
  }
  if (typeof value === 'number' && schema.minimum !== undefined && value < schema.minimum) fail(`小於 ${schema.minimum}`);
  if (typeof value === 'string' && schema.pattern && !new RegExp(schema.pattern).test(value)) fail(`不符 ${schema.pattern}`);
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) fail(`筆數少於 ${schema.minItems}`);
    if (schema.items) value.forEach((v, i) => errs.push(...validate(schema.items, v, `${path}[${i}]`)));
  }
  if (t === 'object') {
    for (const k of schema.required || []) if (!(k in value)) fail(`缺少欄位 ${k}`);
    const props = schema.properties || {};
    for (const [k, v] of Object.entries(value)) {
      if (props[k]) errs.push(...validate(props[k], v, `${path}.${k}`));
      else if (schema.additionalProperties === false) fail(`多餘欄位 ${k}`);
      else if (typeof schema.additionalProperties === 'object') errs.push(...validate(schema.additionalProperties, v, `${path}.${k}`));
    }
  }
  return errs;
}

export function readJson(read, rel) {
  let data;
  try {
    data = read(rel);
  } catch (err) {
    throw new Error(rel + ' 讀取失敗（' + (err.code ?? '無錯誤代碼') + '）');
  }
  try {
    return JSON.parse(data);
  } catch (err) {
    const position = err.message.match(/position (\d+)/)?.[1];
    throw new Error(rel + ' 的 JSON 格式錯誤' + (position ? '，位置 ' + position : ''));
  }
}

export function createCheckRunner(selected, started = performance.now()) {
  const checks = [];
  let active = null;
  const add = (id, pass, detail, ms) => checks.push({
    id, pass: !!pass, detail, ms: ms ?? (active ? undefined : Math.round(performance.now() - started)),
  });
  async function guard(id, fn) {
    if (!selected(id)) return;
    const first = checks.length;
    const parent = active;
    active = { id, start: performance.now() };
    try {
      await fn();
    } catch (err) {
      add(id, false, `例外：${err.message}`);
    } finally {
      const ms = Math.round(performance.now() - active.start);
      for (const check of checks.slice(first)) {
        if (check.group) continue;
        check.ms ??= ms;
        if (check.id !== id) check.group = id;
      }
      active = parent;
    }
  }
  return { checks, add, guard, get active() { return active; } };
}
