// Shaders for the graphics card: from TGSI, the text that Mesa's virgl driver sends, to GLSL ES 3.00.
// parseTGSI(text) -> shader; linkGLSL(vs, fs, key) -> { vs, fs } as source texts, made for each other and for the state in key.
const TGSI = (() => {
  const SW = 'xyzw', num = s => s.startsWith('0x') ? parseInt(s, 16) >>> 0 : +s;
  // -------------------------------------------------------- reading
  // TEMP[3].xyzw  -|CONST[1][ADDR[0].x+2].xxxx|  IMM[0]  SAMP[1]  TEMP[ADDR[0].x+3](1).x
  function operand(t) {
    const o = { neg: false, abs: false, file: '', idx: 0, ind: null, dim: 0, dimInd: null, arr: 0, sw: null }; let s = t.trim();
    if (s[0] === '-') { o.neg = true; s = s.slice(1); } if (s[0] === '|') { o.abs = true; s = s.replace(/\|/g, ''); }
    const m = /^([A-Z]+)/.exec(s); if (!m) return { file: s }; o.file = m[1]; let p = m[1].length; const br = [];
    while (s[p] === '[') { let d = 1, q = p + 1; while (d) { if (s[q] === '[') d++; else if (s[q] === ']') d--; q++; } br.push(s.slice(p + 1, q - 1)); p = q; }
    const index = x => { const i = /^([A-Z]+)\[(\d+)\]\.([xyzw])(?:([+-])(\d+))?$/.exec(x); return i ? { ind: { file: i[1], idx: +i[2], c: i[3] }, idx: i[5] ? (i[4] === '-' ? -i[5] : +i[5]) : 0 } : { ind: null, idx: +x || 0 }; };
    if (br.length > 1) { const a = index(br[0]); o.dim = a.idx; o.dimInd = a.ind; } if (br.length) { const a = index(br[br.length - 1]); o.idx = a.idx; o.ind = a.ind; } o.two = br.length > 1;
    const rest = s.slice(p), ar = /^\((\d+)\)/.exec(rest); if (ar) o.arr = +ar[1]; const w = /\.([xyzw]+)$/.exec(rest); if (w) o.sw = w[1];
    return o;
  }
  const splitArgs = s => { const out = []; let d = 0, a = 0; for (let i = 0; i < s.length; i++) { const c = s[i]; if (c === '[' || c === '(' || c === '{') d++; else if (c === ']' || c === ')' || c === '}') d--; else if (c === ',' && !d) { out.push(s.slice(a, i).trim()); a = i + 1; } } const l = s.slice(a).trim(); if (l) out.push(l); return out; };
  const range = s => { const m = /^(\d+)(?:\.\.(\d+))?$/.exec(s); return [+m[1], +(m[2] || m[1])]; };
  function parse(text) {
    const sh = { stage: '', props: {}, ins: [], outs: [], temps: [], arrays: {}, consts: {}, samps: {}, views: {}, svs: {}, imms: [], code: [], maxTemp: -1, indTemp: false, text };
    for (const raw of text.split('\n')) {
      const l = raw.trim(); if (!l) continue; let m;
      if (/^(VERT|FRAG|GEOM|TESS_CTRL|TESS_EVAL|COMP)/.test(l)) { sh.stage = l.slice(0, 4); continue; }
      if (l.startsWith('PROPERTY')) { m = /^PROPERTY (\S+) (.*)$/.exec(l); sh.props[m[1]] = m[2]; continue; }
      if (l.startsWith('DCL')) {
        const a = splitArgs(l.slice(4)); m = /^([A-Z]+)((?:\[[^\]]*\])+)(?:\.([xyzw]+))?$/.exec(a[0]); if (!m) continue;
        const br = [...m[2].matchAll(/\[([^\]]*)\]/g)].map(x => x[1]), [lo, hi] = br[br.length - 1] ? range(br[br.length - 1]) : [0, 0], sem = a.slice(1).find(x => /^[A-Z_]+(\[\d+\])?$/.test(x) && !/^(LOCAL|INVARIANT|CONSTANT|LINEAR|PERSPECTIVE|CENTROID|SAMPLE)$/.test(x));
        const arr = a.map(x => /^ARRAY\((\d+)\)$/.exec(x)).find(Boolean), sm = sem && /^([A-Z_]+)(?:\[(\d+)\])?$/.exec(sem);
        switch (m[1]) {
          case 'IN': case 'OUT': for (let i = lo; i <= hi; i++) (m[1] === 'IN' ? sh.ins : sh.outs)[i] = { sem: sm ? sm[1] : 'GENERIC', si: sm ? +(sm[2] || 0) + i - lo : i, interp: m[1] === 'IN' ? (a.find((x, k) => k > 1 && /^(CONSTANT|LINEAR|PERSPECTIVE|COLOR)$/.test(x)) || 'PERSPECTIVE') : '', centroid: a.includes('CENTROID'), arr: arr ? +arr[1] : 0 }; if (arr) (m[1] === 'IN' ? sh.inArr ||= {} : sh.outArr ||= {})[arr[1]] = [lo, hi]; break;
          case 'TEMP': if (arr) sh.arrays[arr[1]] = [lo, hi]; sh.maxTemp = Math.max(sh.maxTemp, hi); break;
          case 'CONST': { const b = br.length > 1 ? +br[0] : 0; sh.consts[b] = Math.max(sh.consts[b] || 0, hi + 1); break; }
          case 'SAMP': for (let i = lo; i <= hi; i++) sh.samps[i] ||= {}; break;
          case 'SVIEW': for (let i = lo; i <= hi; i++) sh.views[i] = { target: a[1], type: a[2] }; break;
          case 'SV': sh.svs[lo] = sm ? sm[1] : ''; break;
        }
        continue;
      }
      if ((m = /^IMM\[(\d+)\] (\w+) \{(.*)\}/.exec(l))) { const f = new Float32Array(1), u = new Uint32Array(f.buffer); sh.imms[+m[1]] = m[3].split(',').map(x => { x = x.trim(); if (x.startsWith('0x')) return num(x); if (m[2] === 'FLT32') { f[0] = x === 'inf' ? Infinity : x === '-inf' ? -Infinity : +x; return u[0]; } return +x >>> 0; }); while (sh.imms[+m[1]].length < 4) sh.imms[+m[1]].push(0); continue; }
      if ((m = /^\d+:\s+(\w+)(.*)$/.exec(l))) {
        let op = m[1], sat = false; op = op.replace(/_PRECISE/, ''); if (op.endsWith('_SAT')) { sat = true; op = op.slice(0, -4); } op = op.replace(/_PRECISE/, '');
        const a = splitArgs(m[2].replace(/\s:\d+\s*$/, '')), i = { op, sat, dst: null, src: [], target: '', offs: null };
        const tex = a.findIndex(x => /^(UNKNOWN|BUFFER|[123]D|CUBE|RECT|SHADOW\w+|[12]D_\w+|CUBE_ARRAY|2D_MSAA|2D_ARRAY_MSAA)$/.test(x)); if (tex >= 0) { i.target = a[tex]; if (a[tex + 1]) i.offs = operand(a[tex + 1]); a.length = tex; }
        const ops = a.map(operand); if (!/^(IF|UIF|KILL_IF|KILL|ELSE|ENDIF|BGNLOOP|ENDLOOP|BRK|CONT|RET|END|EMIT|ENDPRIM|SWITCH|CASE|DEFAULT|ENDSWITCH|NOP|MEMBAR|BARRIER|CAL|BGNSUB|ENDSUB|STORE)$/.test(op) && ops.length) i.dst = ops.shift(); i.src = ops;
        for (const o of [i.dst, ...i.src, i.offs]) if (o) { if (o.file === 'TEMP') { if (o.ind && !o.arr) sh.indTemp = true; sh.maxTemp = Math.max(sh.maxTemp, o.idx); } if (o.file === 'CONST' && !o.ind) sh.consts[o.dim] = Math.max(sh.consts[o.dim] || 0, o.idx + 1); if ((o.file === 'IN' || o.file === 'OUT') && o.ind) sh['ind' + o.file] = true; }
        const s = i.src.find(o => o.file === 'SAMP'); if (s) { const e = sh.samps[s.idx] ||= {}; if (i.target && i.target !== 'UNKNOWN') e.target = i.target; e.used = true; if (/^(TXF|TXQ)$/.test(op)) e.raw = true; }
        sh.code.push(i);
      }
    }
    for (const i in sh.samps) { const v = sh.views[i], s = sh.samps[i]; s.type = v && v.type || 'FLOAT'; s.target ||= v && v.target || '2D'; }
    return sh;
  }

  // -------------------------------------------------------- writing
  const f32 = new Float32Array(1), u32 = new Uint32Array(f32.buffer);
  const lit = u => { u32[0] = u; const f = f32[0]; if (!isFinite(f)) return `uintBitsToFloat(${u}u)`; if (Object.is(f, -0)) return '-0.0'; if (f && Math.abs(f) < 1.2e-38) return `uintBitsToFloat(${u}u)`; const s = String(f); return /[.e]/.test(s) ? s : s + '.0'; };
  const SAMPLER = { '1D': '2D', '2D': '2D', '3D': '3D', CUBE: 'Cube', RECT: '2D', '1D_ARRAY': '2DArray', '2D_ARRAY': '2DArray', SHADOW1D: '2DShadow', SHADOW2D: '2DShadow', SHADOWRECT: '2DShadow', SHADOWCUBE: 'CubeShadow', SHADOW1D_ARRAY: '2DArrayShadow', SHADOW2D_ARRAY: '2DArrayShadow', BUFFER: '2D', '2D_MSAA': '2D', '2D_ARRAY_MSAA': '2DArray', CUBE_ARRAY: '2DArray', SHADOWCUBE_ARRAY: '2DArrayShadow' };
  const HELP = {
    tosrgb: 'vec4 tosrgb(vec4 c) { vec3 a = clamp(c.rgb, 0., 1.); return vec4(mix(1.055 * pow(a, vec3(1. / 2.4)) - .055, a * 12.92, lessThanEqual(a, vec3(.0031308))), c.a); }',
    unsrgb: 'vec4 unsrgb(vec4 c) { return vec4(mix(pow((c.rgb + .055) / 1.055, vec3(2.4)), c.rgb / 12.92, lessThanEqual(c.rgb, vec3(.04045))), c.a); }',
    cube: 'vec3 cubeface(vec3 d) { vec3 a = abs(d); float m; vec2 t; float f; if (a.x >= a.y && a.x >= a.z) { m = a.x; f = d.x > 0. ? 0. : 1.; t = vec2(d.x > 0. ? -d.z : d.z, -d.y); } else if (a.y >= a.z) { m = a.y; f = d.y > 0. ? 2. : 3.; t = vec2(d.x, d.y > 0. ? d.z : -d.z); } else { m = a.z; f = d.z > 0. ? 4. : 5.; t = vec2(d.z > 0. ? d.x : -d.x, -d.y); } return vec3(t / m * .5 + .5, f); }',
    msb: 'int msb(uint v) { int r = -1; for (int i = 0; i < 32; i++) if (((v >> i) & 1u) != 0u) r = i; return r; }',
    lsb: 'int lsb(uint v) { for (int i = 0; i < 32; i++) if (((v >> i) & 1u) != 0u) return i; return -1; }',
    popc: 'int popc(uint v) { v = v - ((v >> 1) & 0x55555555u); v = (v & 0x33333333u) + ((v >> 2) & 0x33333333u); return int((((v + (v >> 4)) & 0x0f0f0f0fu) * 0x01010101u) >> 24); }',
    brev: 'uint brev(uint v) { v = ((v >> 1) & 0x55555555u) | ((v & 0x55555555u) << 1); v = ((v >> 2) & 0x33333333u) | ((v & 0x33333333u) << 2); v = ((v >> 4) & 0x0f0f0f0fu) | ((v & 0x0f0f0f0fu) << 4); v = ((v >> 8) & 0x00ff00ffu) | ((v & 0x00ff00ffu) << 8); return (v >> 16) | (v << 16); }',
    mulhi: 'uint mulhi(uint a, uint b) { uint al = a & 65535u, ah = a >> 16, bl = b & 65535u, bh = b >> 16, m = ah * bl + ((al * bl) >> 16), n = al * bh + (m & 65535u); return ah * bh + (m >> 16) + (n >> 16); }',
    imulhi: 'int imulhi(int a, int b) { uint h = mulhi(uint(a), uint(b)); return int(h) - (a < 0 ? b : 0) - (b < 0 ? a : 0); }',
  };
  const each = (g, ...a) => `vec4(${[0, 1, 2, 3].map(i => g(i)).join(', ')})`;
  // op -> [types of the sources, result type, text]; %0 %1 %2 are whole vectors.  x: a scalar of the first component, for all
  const F = 'f', I = 'i', U = 'u', B = c => `mix(vec4(0.), vec4(1.), ${c})`, M = c => `(uvec4(${c}) * 0xffffffffu)`;
  const OPS = {
    MOV: [F, F, '%0'], ADD: ['ff', F, '(%0 + %1)'], MUL: ['ff', F, '(%0 * %1)'], MAD: ['fff', F, '(%0 * %1 + %2)'], FMA: ['fff', F, '(%0 * %1 + %2)'], DIV: ['ff', F, '(%0 / %1)'], MIN: ['ff', F, 'min(%0, %1)'], MAX: ['ff', F, 'max(%0, %1)'],
    DP2: ['ff', F, 'vec4(dot(%0.xy, %1.xy))'], DP3: ['ff', F, 'vec4(dot(%0.xyz, %1.xyz))'], DP4: ['ff', F, 'vec4(dot(%0, %1))'], DST: ['ff', F, 'vec4(1., %0.y * %1.y, %0.z, %1.w)'],
    LRP: ['fff', F, 'mix(%2, %1, %0)'], FRC: [F, F, 'fract(%0)'], FLR: [F, F, 'floor(%0)'], CEIL: [F, F, 'ceil(%0)'], TRUNC: [F, F, 'trunc(%0)'], ROUND: [F, F, 'roundEven(%0)'], SSG: [F, F, 'sign(%0)'],
    RCP: [F, F, 'vec4(1. / %0.x)'], RSQ: [F, F, 'vec4(inversesqrt(abs(%0.x)))'], SQRT: [F, F, 'vec4(sqrt(%0.x))'], EX2: [F, F, 'vec4(exp2(%0.x))'], LG2: [F, F, 'vec4(log2(%0.x))'], POW: ['ff', F, 'vec4(pow(%0.x, %1.x))'], COS: [F, F, 'vec4(cos(%0.x))'], SIN: [F, F, 'vec4(sin(%0.x))'],
    EXP: [F, F, 'vec4(exp2(floor(%0.x)), fract(%0.x), exp2(%0.x), 1.)'], LOG: [F, F, 'vec4(floor(log2(abs(%0.x))), abs(%0.x) / exp2(floor(log2(abs(%0.x)))), log2(abs(%0.x)), 1.)'], LIT: [F, F, 'vec4(1., max(%0.x, 0.), %0.x > 0. ? pow(max(%0.y, 0.), clamp(%0.w, -128., 128.)) : 0., 1.)'],
    DDX: [F, F, 'dFdx(%0)'], DDY: [F, F, 'dFdy(%0)'], DDX_FINE: [F, F, 'dFdx(%0)'], DDY_FINE: [F, F, 'dFdy(%0)'],
    SLT: ['ff', F, B('lessThan(%0, %1)')], SGE: ['ff', F, B('greaterThanEqual(%0, %1)')], SEQ: ['ff', F, B('equal(%0, %1)')], SGT: ['ff', F, B('greaterThan(%0, %1)')], SLE: ['ff', F, B('lessThanEqual(%0, %1)')], SNE: ['ff', F, B('notEqual(%0, %1)')], CMP: ['fff', F, 'mix(%2, %1, lessThan(%0, vec4(0.)))'],
    FSLT: ['ff', U, M('lessThan(%0, %1)')], FSGE: ['ff', U, M('greaterThanEqual(%0, %1)')], FSEQ: ['ff', U, M('equal(%0, %1)')], FSNE: ['ff', U, M('notEqual(%0, %1)')],
    F2I: [F, I, 'ivec4(%0)'], F2U: [F, U, 'uvec4(%0)'], I2F: [I, F, 'vec4(%0)'], U2F: [U, F, 'vec4(%0)'],
    UADD: ['uu', U, '(%0 + %1)'], UMUL: ['uu', U, '(%0 * %1)'], UMAD: ['uuu', U, '(%0 * %1 + %2)'], IDIV: ['ii', I, '(%0 / max(abs(%1), 1) * sign(%1))'], UDIV: ['uu', U, '(%0 / max(%1, 1u))'], UMOD: ['uu', U, '(%0 % max(%1, 1u))'], MOD: ['ii', I, '(%0 - %0 / max(abs(%1), 1) * max(abs(%1), 1))'],
    INEG: [I, I, '(-%0)'], IABS: [I, I, 'abs(%0)'], ISSG: [I, I, 'sign(%0)'], IMAX: ['ii', I, 'max(%0, %1)'], IMIN: ['ii', I, 'min(%0, %1)'], UMAX: ['uu', U, 'max(%0, %1)'], UMIN: ['uu', U, 'min(%0, %1)'],
    ISGE: ['ii', U, M('greaterThanEqual(%0, %1)')], ISLT: ['ii', U, M('lessThan(%0, %1)')], USGE: ['uu', U, M('greaterThanEqual(%0, %1)')], USLT: ['uu', U, M('lessThan(%0, %1)')], USEQ: ['uu', U, M('equal(%0, %1)')], USNE: ['uu', U, M('notEqual(%0, %1)')],
    SHL: ['uu', U, '(%0 << (%1 & 31u))'], USHR: ['uu', U, '(%0 >> (%1 & 31u))'], ISHR: ['iu', I, '(%0 >> (%1 & 31u))'], AND: ['uu', U, '(%0 & %1)'], OR: ['uu', U, '(%0 | %1)'], XOR: ['uu', U, '(%0 ^ %1)'], NOT: [U, U, '(~%0)'],
    UCMP: ['uff', F, 'mix(%2, %1, notEqual(%0, uvec4(0u)))'], PK2H: [F, U, 'uvec4(packHalf2x16(%0.xy))'], UP2H: [U, F, 'unpackHalf2x16(%0.x).xyxy'],
    IMUL_HI: ['ii', I, each(i => `imulhi(%0[${i}], %1[${i}])`).replace(/^vec4/, 'ivec4'), 'mulhi', 'imulhi'], UMUL_HI: ['uu', U, each(i => `mulhi(%0[${i}], %1[${i}])`).replace(/^vec4/, 'uvec4'), 'mulhi'],
    IMSB: [I, I, each(i => `msb(uint(%0[${i}] < 0 ? ~%0[${i}] : %0[${i}]))`).replace(/^vec4/, 'ivec4'), 'msb'], UMSB: [U, I, each(i => `msb(%0[${i}])`).replace(/^vec4/, 'ivec4'), 'msb'], LSB: [U, I, each(i => `lsb(%0[${i}])`).replace(/^vec4/, 'ivec4'), 'lsb'], POPC: [U, I, each(i => `popc(%0[${i}])`).replace(/^vec4/, 'ivec4'), 'popc'], BREV: [U, U, each(i => `brev(%0[${i}])`).replace(/^vec4/, 'uvec4'), 'brev'],
    UBFE: ['uuu', U, each(i => `(%2[${i}] == 0u ? 0u : (%0[${i}] >> %1[${i}]) & (0xffffffffu >> (32u - %2[${i}])))`).replace(/^vec4/, 'uvec4')], IBFE: ['iuu', I, each(i => `(%2[${i}] == 0u ? 0 : (%0[${i}] << (32u - %1[${i}] - %2[${i}])) >> (32u - %2[${i}]))`).replace(/^vec4/, 'ivec4')],
    BFI: ['uuuu', U, each(i => `(%3[${i}] == 0u ? %0[${i}] : (%0[${i}] & ~((0xffffffffu >> (32u - %3[${i}])) << %2[${i}])) | ((%1[${i}] << %2[${i}]) & ((0xffffffffu >> (32u - %3[${i}])) << %2[${i}])))`).replace(/^vec4/, 'uvec4')],
    ARL: [F, I, 'ivec4(floor(%0))'], ARR: [F, I, 'ivec4(roundEven(%0))'], UARL: [I, I, '%0'],
  };
  const V = { f: 'vec4', i: 'ivec4', u: 'uvec4' }, vname = (sem, i) => `v_${sem}${i}`;
  const cast = (e, from, to) => from === to ? e : from === 'f' ? `floatBitsTo${to === 'i' ? 'Int' : 'Uint'}(${e})` : to === 'f' ? `${from === 'i' ? 'int' : 'uint'}BitsToFloat(${e})` : `${V[to]}(${e})`;

  function body(sh, ctx) {             // -> lines; ctx: { input(o), out names, key }
    const L = [], help = ctx.help, vs = sh.stage === 'VERT';
    const ind = o => `${o.ind.file === 'ADDR' ? `a${o.ind.idx}.${o.ind.c}` : `floatBitsToInt(${reg(o.ind.file, o.ind.idx)}.${o.ind.c})`}`;
    const reg = (file, i) => file === 'TEMP' ? (sh.indTemp ? `T[${i}]` : inArr(i) || `t${i}`) : `a${i}`;
    const inArr = i => { for (const k in sh.arrays) { const [a, b] = sh.arrays[k]; if (i >= a && i <= b) return `A${k}[${i - a}]`; } return ''; };
    const at = (o, n) => o.ind ? `clamp(${ind(o)}${o.idx ? ` + ${o.idx}` : ''}, 0, ${Math.max(0, n - 1)})` : o.idx;
    const raw = (o, t) => {            // the whole register, as type t
      switch (o.file) {
        case 'TEMP': if (o.ind) { if (o.arr && !sh.indTemp) { const [a, b] = sh.arrays[o.arr]; return cast(`A${o.arr}[clamp(${ind(o)} + ${o.idx - a}, 0, ${b - a})]`, 'f', t); } return cast(`T[${at(o, sh.maxTemp + 1)}]`, 'f', t); } return cast(reg('TEMP', o.idx), 'f', t);
        case 'IMM': { const m = sh.imms[o.idx]; return t === 'f' ? `vec4(${m.map(lit).join(', ')})` : t === 'u' ? `uvec4(${m.map(x => x + 'u').join(', ')})` : `ivec4(${m.map(x => (x | 0) === -2147483648 ? '(-2147483647 - 1)' : x | 0).join(', ')})`; }
        case 'CONST': return cast(`${vs ? 'vc' : 'fc'}${o.dim}[${at(o, ctx.constSize(o.dim))}]`, 'f', t);
        case 'IN': if (o.ind) return cast(`I[${at(o, sh.ins.length)}]`, 'f', t); return ctx.input(o.idx, t);
        case 'OUT': return cast(ctx.output(o.idx), 'f', t);
        case 'SV': return ctx.sysval(sh.svs[o.idx], t);
        case 'ADDR': return cast(`a${o.idx}`, 'i', t);
      }
      return `${V[t]}(0)`;
    };
    const src = (o, t) => {
      let e;
      if (o.file === 'IMM') { const m = sh.imms[o.idx], sw = o.sw ? [...(o.sw + o.sw[o.sw.length - 1].repeat(3)).slice(0, 4)] : [...SW]; e = raw({ file: 'IMM', idx: 0 }, t) && (() => { const l = sw.map(c => m[SW.indexOf(c)]); return t === 'f' ? `vec4(${l.map(lit).join(', ')})` : t === 'u' ? `uvec4(${l.map(x => x + 'u').join(', ')})` : `ivec4(${l.map(x => (x | 0) === -2147483648 ? '(-2147483647 - 1)' : x | 0).join(', ')})`; })(); }
      else { e = raw(o, t); if (o.sw && o.sw !== SW) { const s = (o.sw + o.sw[o.sw.length - 1].repeat(3)).slice(0, 4); if (s !== SW) e += '.' + s; } }
      if (o.abs) e = t === 'u' ? `uvec4(abs(ivec4(${e})))` : `abs(${e})`; if (o.neg) e = t === 'u' ? `uvec4(-ivec4(${e}))` : `(-${e})`; return e;
    };
    const put = (i, e, t) => {         // e: a vec4 of type t
      const o = i.dst, m = o.sw && o.sw !== SW ? '.' + o.sw : ''; if (i.sat && t === 'f') e = `clamp(${e}, 0., 1.)`;
      let d; if (o.file === 'ADDR') { L.push(`a${o.idx}${m} = ${cast(e, t, 'i')}${m};`); return; }
      if (o.file === 'TEMP') { if (o.ind) d = o.arr && !sh.indTemp ? `A${o.arr}[clamp(${ind(o)} + ${o.idx - sh.arrays[o.arr][0]}, 0, ${sh.arrays[o.arr][1] - sh.arrays[o.arr][0]})]` : `T[${at(o, sh.maxTemp + 1)}]`; else d = reg('TEMP', o.idx); }
      else if (o.file === 'OUT') d = o.ind ? `O[${at(o, sh.outs.length)}]` : ctx.output(o.idx); else return;
      L.push(`${d}${m} = ${cast(e, t, 'f')}${m};`);
    };
    const tex = i => {
      const si = i.src.findIndex(o => o.file === 'SAMP'), n = i.src[si].idx, info = sh.samps[n], s = `${vs ? 'vs' : 'fs'}${n}`, T = i.target === 'UNKNOWN' ? info.target : i.target, shadow = T.startsWith('SHADOW'), it = info.type === 'SINT' ? 'i' : info.type === 'UINT' ? 'u' : 'f';
      const c = src(i.src[0], 'f'), one = T === '1D' || T === 'SHADOW1D', rect = /RECT/.test(T), cube = /CUBE/.test(T), arr = /ARRAY/.test(T), size = `vec2(textureSize(${s}, 0)${arr ? '.xy' : ''})`;
      const finish = (e, scalar) => { if (scalar) e = `vec4(${e})`; const w = ctx.key.swz && ctx.key.swz[(vs ? 'v' : 'f') + n]; if (w && !shadow || w && scalar) e = ctx.swizzle(w, e, it); put(i, e, scalar ? 'f' : it); };
      const v = `c${ctx.n++}`; L.push(`vec4 ${v} = ${c};`); let lod = i.op === 'TXB' || i.op === 'TXL' ? `${v}.w` : null; if (i.op === 'TXB2' || i.op === 'TXL2') lod = `${src(i.src[1], 'f')}.x`; if (i.op === 'TXP') L.push(`${v}.xyz /= ${v}.w;`);
      const off = i.offs && i.offs.file === 'IMM' ? [...(i.offs.sw || 'xyz')].slice(0, T === '3D' ? 3 : one ? 1 : 2).map(k => sh.imms[i.offs.idx][SW.indexOf(k)] | 0) : null, nz = off && off.some(x => x), O = nz ? 'Offset' : '', ofs = nz ? `, ${T === '3D' ? `ivec3(${off})` : `ivec2(${one ? off[0] + ', 0' : off})`}` : '';
      if (i.op === 'TXF') {
        const k = `k${ctx.n++}`; L.push(`ivec4 ${k} = ${src(i.src[0], 'i')};`); if (off) off.forEach((x, j) => x && L.push(`${k}.${SW[j]} += ${x};`));
        const at = T === 'BUFFER' ? `ivec2(${k}.x & 4095, ${k}.x >> 12)` : T === '3D' || T === '2D_ARRAY' || T === '2D_ARRAY_MSAA' ? `${k}.xyz` : T === '1D_ARRAY' ? `ivec3(${k}.x, 0, ${k}.y)` : one ? `ivec2(${k}.x, 0)` : `${k}.xy`;
        return finish(`texelFetch(${s}, ${at}, ${T === 'BUFFER' || rect || /MSAA/.test(T) ? 0 : k + '.w'})`);
      }
      if (i.op === 'TXQ') { const l = /RECT|BUFFER|MSAA/.test(T) ? '0' : `${src(i.src[0], 'i')}.x`; put(i, T === 'BUFFER' ? `ivec4(${s}n)` : T === '3D' || arr ? (T === '1D_ARRAY' ? `ivec4(textureSize(${s}, ${l}).xz, 1, 1)` : `ivec4(textureSize(${s}, ${l}), 1)`) : `ivec4(textureSize(${s}, ${l}), 1, 1)`, 'i'); return; }
      if (i.op === 'LODQ') return put(i, 'vec4(0.)', 'f');
      if (i.op === 'TG4') {
        const comp = shadow ? 0 : i.src[1].file === 'IMM' ? sh.imms[i.src[1].idx][SW.indexOf((i.src[1].sw || 'x')[0])] & 3 : 0, z = `z${ctx.n++}`; if (cube) return finish(`texture(${s}, ${v}.xyz)`);
        L.push(`vec2 ${z} = ${size}; vec2 ${z}b = (floor(${v}.xy${rect ? '' : ` * ${z}`} - .5) + .5${nz ? ` + vec2(${off})` : ''}) / ${z};`); const g = (x, y) => shadow ? `textureLod(${s}, vec3(${z}b + vec2(${x}, ${y}) / ${z}, ${v}.z), 0.)` : `textureLod(${s}, ${arr ? `vec3(${z}b + vec2(${x}, ${y}) / ${z}, ${v}.z)` : `${z}b + vec2(${x}, ${y}) / ${z}`}, 0.)`;
        const w = ctx.key.swz && ctx.key.swz[(vs ? 'v' : 'f') + n], pick = e => shadow ? e : `${w ? ctx.swizzle(w, e, it) : e}.${SW[comp]}`; if (shadow && arr) return finish(`texture(${s}, vec4(${v}.xyz, ${v}.w))`, true); return put(i, `${V[shadow ? 'f' : it]}(${pick(g('0.', '1.'))}, ${pick(g('1.', '1.'))}, ${pick(g('1.', '0.'))}, ${pick(g('0.', '0.'))})`, shadow ? 'f' : it);
      }
      if (rect) L.push(`${v}.xy /= ${size};`);
      if (T === 'CUBE_ARRAY' || T === 'SHADOWCUBE_ARRAY') { help.add('cube'); const k = `f${ctx.n++}`; L.push(`vec3 ${k} = cubeface(${v}.xyz); ${k}.z += 6. * floor(${v}.w + .5);`); const e = shadow ? `texture(${s}, vec4(${k}, ${src(i.src[1], 'f')}.x))` : /TXL/.test(i.op) || vs ? `textureLod(${s}, ${k}, ${lod || '0.'})` : `texture(${s}, ${k}${/TXB/.test(i.op) ? ', ' + lod : ''})`; return finish(e, shadow); }
      let at;
      if (shadow) at = T === 'SHADOWCUBE' ? v : T === 'SHADOW2D_ARRAY' ? v : T === 'SHADOW1D_ARRAY' ? `vec4(${v}.x, .5, ${v}.y, ${v}.z)` : one ? `vec3(${v}.x, .5, ${v}.z)` : `${v}.xyz`;
      else at = T === '3D' || cube || T === '2D_ARRAY' ? `${v}.xyz` : T === '1D_ARRAY' ? `vec3(${v}.x, .5, ${v}.y)` : one ? `vec2(${v}.x, .5)` : `${v}.xy`;
      if (i.op === 'TXD') { const g = k => { const e = src(i.src[k], 'f'); return T === '3D' || cube ? `${e}.xyz` : one || T === '1D_ARRAY' ? `vec2(${e}.x, 0.)` : rect ? `(${e}.xy / ${size})` : `${e}.xy`; }; return finish(`textureGrad${O}(${s}, ${at}, ${g(1)}, ${g(2)}${ofs})`, shadow); }
      if (/TXL/.test(i.op) || vs) { if (shadow && (cube || arr)) return finish(`texture(${s}, ${at})`, true); return finish(`textureLod${O}(${s}, ${at}, ${lod || '0.'}${ofs})`, shadow); }
      const bias = /TXB/.test(i.op) && !(shadow && arr) ? `, ${lod}` : ''; finish(`texture${O}(${s}, ${at}${ofs}${bias})`, shadow);
    };
    for (const i of sh.code) {
      const o = OPS[i.op]; if (/^(TEX|TX[A-Z0-9]+|TG4|LODQ)$/.test(i.op)) { L.push('{'); tex(i); L.push('}'); continue; }
      if (o) { for (const h of o.slice(3)) help.add(h); let e = o[2]; const t = o[0], need = i.src.map((s, k) => src(s, t[Math.min(k, t.length - 1)])); if ((e.match(/%\d\[/g) || []).length) { const names = need.map((x, k) => { const n = `x${ctx.n++}`; L.push(`${V[t[Math.min(k, t.length - 1)]]} ${n} = ${x};`); return n; }); e = e.replace(/%(\d)/g, (_, k) => names[+k] || need[0]); } else e = e.replace(/%(\d)/g, (_, k) => need[+k] || need[0]); put(i, e, o[1]); continue; }
      switch (i.op) {
        case 'IF': L.push(`if (${src(i.src[0], 'f')}.x != 0.) {`); break; case 'UIF': L.push(`if (${src(i.src[0], 'u')}.x != 0u) {`); break;
        case 'ELSE': L.push('} else {'); break; case 'ENDIF': case 'ENDLOOP': L.push('}'); break; case 'BGNLOOP': L.push('while (true) {'); break;
        case 'BRK': L.push('break;'); break; case 'CONT': L.push('continue;'); break; case 'RET': L.push('return;'); break;
        case 'KILL': L.push('discard;'); break; case 'KILL_IF': L.push(`if (any(lessThan(${src(i.src[0], 'f')}, vec4(0.)))) discard;`); break;
        case 'END': case 'NOP': break;
        default: ctx.missing.add(i.op); if (i.dst) put(i, 'vec4(0.)', 'f');
      }
    }
    return L;
  }
  function decls(sh, L, constSize, ubo) {
    const vs = sh.stage === 'VERT', p = vs ? 'v' : 'f';
    for (const b in sh.consts) { const n = constSize(b); L.push(ubo(b) ? `layout(std140) uniform ${p.toUpperCase()}C${b} { vec4 ${p}c${b}[${n}]; };` : `uniform vec4 ${p}c${b}[${n}];`); }
    for (const i in sh.samps) if (sh.samps[i].used) { const s = sh.samps[i], t = SAMPLER[s.target] || '2D'; L.push(`uniform highp ${/Shadow/.test(t) ? '' : s.type === 'SINT' ? 'i' : s.type === 'UINT' ? 'u' : ''}sampler${t} ${p}s${i};`); if (s.target === 'BUFFER') L.push(`uniform int ${p}s${i}n;`); }
    const T = []; if (sh.indTemp) T.push(`vec4 T[${sh.maxTemp + 1}];`); else { for (const k in sh.arrays) T.push(`vec4 A${k}[${sh.arrays[k][1] - sh.arrays[k][0] + 1}];`); const l = []; for (let i = 0; i <= sh.maxTemp; i++) if (!Object.values(sh.arrays).some(([a, b]) => i >= a && i <= b)) l.push(`t${i} = vec4(0.)`); if (l.length) T.push(`vec4 ${l.join(', ')};`); }
    if (sh.code.some(i => [i.dst, ...i.src].some(o => o && (o.file === 'ADDR' || o.ind && o.ind.file === 'ADDR')))) T.push('ivec4 a0 = ivec4(0), a1 = ivec4(0), a2 = ivec4(0), a3 = ivec4(0);');
    L.push(...T);
  }
  const HEAD = '#version 300 es\nprecision highp float; precision highp int; precision highp sampler2D; precision highp sampler3D; precision highp samplerCube; precision highp sampler2DArray; precision highp sampler2DShadow; precision highp samplerCubeShadow; precision highp sampler2DArrayShadow; precision highp isampler2D; precision highp usampler2D; precision highp isampler3D; precision highp usampler3D; precision highp isampler2DArray; precision highp usampler2DArray; precision highp isamplerCube; precision highp usamplerCube;';
  /*
   * key: { swz: { f0: 'zyx1' or with 's' in front for sRGB }, attr: ['f' | 'i' | 'u' | 'b' (float, red and blue swapped)...], outs: [{ t: 'f' | 'i' | 'u', w: swizzle or '', srgb }...],
   *        dual: 1 a second colour for blending, 2 the same without help from WebGL, with fs, fd: factors; near: depth clamped here; the vertex shader's so: what goes to buffers, see gpudraw.js
   *        alpha: function or 7 (always), flat, two, sprites: bits, points, upper, clip: bits, consts: vec4s in a buffer from which on it is a uniform block }
   */
  function link(vs, fs, key) {
    const help = new Set(), missing = new Set(), kinds = {}, ubo = (sh, b) => +b > 0 || sh.consts[b] > key.consts;
    const swizzle = (w, e, t) => { if (w.length === 5) { const h = w[0] === 's' ? 'unsrgb' : 'tosrgb'; w = w.slice(1); help.add(h); e = `${h}(${e})`; } if (w === SW) return e; const n = `sw_${t}_${w}`; if (!kinds[n]) kinds[n] = /[01]/.test(w) ? `${V[t]} ${n}(${V[t]} v) { return ${V[t]}(${[...w].map(c => c === '0' ? '0' : c === '1' ? '1' : 'v.' + c).join(', ')}); }` : `${V[t]} ${n}(${V[t]} v) { return v.${w}; }`; return `${n}(${e})`; };
    const mk = sh => ({ key, help, missing, n: 0, swizzle, constSize: b => Math.max(1, sh.consts[b] || 1) });
    const out = {}, fins = fs.ins.filter(Boolean), needs = new Map(), lin = new Set();        // name -> flat; lin: straight on the screen, without perspective: times w here, divided by it there
    for (const v of fins) if (!/^(POSITION|FACE|PCOORD|PRIMID)$/.test(v.sem) && !(key.points && /^(GENERIC|TEXCOORD)$/.test(v.sem) && key.sprites >> v.si & 1)) { const n = vname(v.sem, v.si); needs.set(n, v.interp === 'CONSTANT' || v.interp === 'COLOR' && key.flat); if (v.interp === 'LINEAR') lin.add(n).add(n.replace('COLOR', 'BCOLOR')); }
    if (key.two) for (const [n, f] of [...needs]) if (/^v_COLOR/.test(n)) needs.set(n.replace('COLOR', 'BCOLOR'), f);
    { // ---- vertex shader
      const c = mk(vs), L = [HEAD]; const A = vs.ins.map((v, i) => v && (key.attr[i] || 'f'));
      vs.ins.forEach((v, i) => { if (v) L.push(`layout(location = ${i}) in ${V[A[i] === 'b' ? 'f' : A[i]]} i${i};`); });
      L.push('uniform vec4 u_vp; uniform vec4 u_z; uniform int u_base;'); if (key.clip) L.push('uniform vec4 u_clip[8];'); for (let k = 0; k < 2; k++) if (key.clip >> k * 4 & 15) L.push(`out vec4 v_clip${k};`);
      for (const [n, f] of needs) L.push(`${f ? 'flat ' : ''}out vec4 ${n};`); const so = vs.so ? vs.so.o : []; so.forEach((s, i) => L.push(`flat out ${s.n > 1 ? 'uvec' + s.n : 'uint'} tf${i};`)); decls(vs, L, c.constSize, b => ubo(vs, b));
      const used = vs.outs.map((v, i) => v && `o${i}`).filter(Boolean); if (vs.indOUT) L.push(`vec4 O[${vs.outs.length}];`); else if (used.length) L.push(`vec4 ${used.map(x => x + ' = vec4(0., 0., 0., 1.)').join(', ')};`); if (vs.indIN) L.push(`vec4 I[${vs.ins.length}];`);
      c.input = (i, t) => A[i] === 'b' ? cast(`i${i}.zyxw`, 'f', t) : cast(`i${i}`, A[i] || 'f', t); c.output = i => vs.indOUT ? `O[${i}]` : `o${i}`;
      c.sysval = (s, t) => s === 'INSTANCEID' ? cast('ivec4(gl_InstanceID)', 'i', t) : s === 'VERTEXID' ? cast('ivec4(gl_VertexID + u_base)', 'i', t) : s === 'VERTEXID_NOBASE' ? cast('ivec4(gl_VertexID)', 'i', t) : s === 'BASEVERTEX' ? cast('ivec4(u_base)', 'i', t) : `${V[t]}(0)`;
      const b = body(vs, c), E = [], find = (s, i) => { const k = vs.outs.findIndex(v => v && v.sem === s && v.si === i); return k < 0 ? null : c.output(k); };
      const pos = find('POSITION', 0) || 'vec4(0., 0., 0., 1.)'; E.push(`vec4 p = ${pos}; gl_Position = vec4(p.x * u_vp.x + p.w * u_vp.z, p.y * u_vp.y + p.w * u_vp.w, p.z * u_z.x + p.w * u_z.y, p.w);${key.near ? ' gl_Position.z = clamp(gl_Position.z, -abs(gl_Position.w), abs(gl_Position.w));' : ''}`);
      const ps = find('PSIZE', 0); E.push(ps ? `gl_PointSize = u_z.w > 0. ? ${ps}.x : u_z.z;` : 'gl_PointSize = u_z.z;');
      for (const [n] of needs) { const m = /^v_([A-Z_]+?)(\d+)$/.exec(n); E.push(`${n} = ${find(m[1], +m[2]) || (m[1] === 'BCOLOR' && find('COLOR', +m[2])) || 'vec4(0., 0., 0., 1.)'}${lin.has(n) ? ' * p.w' : ''};`); }
      so.forEach((s, i) => E.push(`tf${i} = floatBitsToUint(${vs.outs[s.r] ? c.output(s.r) : 'vec4(0.)'}.${SW.slice(s.c, s.c + s.n)});`));
      if (key.clip) { const cd = [find('CLIPDIST', 0), find('CLIPDIST', 1)], cv = find('CLIPVERTEX', 0) || 'p'; for (let k = 0; k < 2; k++) if (key.clip >> k * 4 & 15) E.push(cd[k] ? `v_clip${k} = ${cd[k]};` : `v_clip${k} = vec4(${[0, 1, 2, 3].map(j => `dot(${cv}, u_clip[${k * 4 + j}])`).join(', ')});`); }
      out.vs = [L, kindsHelp(), `void body() {\n${b.join('\n')}\n}`, `void main() {${vs.indIN ? vs.ins.map((v, i) => v ? ` I[${i}] = ${c.input(i, 'f')};` : '').join('') : ''} body(); ${E.join('\n')} }`].flat().join('\n');
    }
    { // ---- fragment shader
      for (const k in kinds) delete kinds[k]; help.clear(); const c = mk(fs), L = [key.dual === 1 ? HEAD.replace('\n', '\n#extension GL_EXT_blend_func_extended : require\n') : HEAD], vary = n => lin.has(n) ? `(${n} * gl_FragCoord.w)` : n;
      for (const [n, f] of needs) L.push(`${f ? 'flat ' : ''}in vec4 ${n};`); for (let k = 0; k < 2; k++) if (key.clip >> k * 4 & 15) L.push(`in vec4 v_clip${k};`);
      L.push('uniform vec4 u_fs;'); decls(fs, L, c.constSize, b => ubo(fs, b)); const names = fs.outs.map((v, i) => v && `o${i}`).filter(Boolean); if (names.length) L.push(`vec4 ${names.map(x => x + ' = vec4(0.)').join(', ')};`); if (fs.indIN) L.push(`vec4 I[${fs.ins.length}];`);
      const half = fs.props.FS_COORD_PIXEL_CENTER === 'INTEGER' ? ' - vec2(.5)' : '', low = fs.props.FS_COORD_ORIGIN === 'LOWER_LEFT';
      c.input = (i, t) => { const v = fs.ins[i]; let e; if (!v) e = 'vec4(0.)'; else if (v.sem === 'POSITION') e = `vec4(${low ? 'vec2(gl_FragCoord.x, u_fs.y - gl_FragCoord.y)' : 'gl_FragCoord.xy'}${half}, gl_FragCoord.zw)`; else if (v.sem === 'FACE') e = 'vec4(gl_FrontFacing ? 1. : -1.)'; else if (v.sem === 'PCOORD' || key.points && /^(GENERIC|TEXCOORD)$/.test(v.sem) && key.sprites >> v.si & 1) e = `vec4(gl_PointCoord.x, ${key.upper ? '1. - gl_PointCoord.y' : 'gl_PointCoord.y'}, 0., 1.)`; else if (v.sem === 'PRIMID') e = 'vec4(0.)'; else e = key.two && v.sem === 'COLOR' ? `(gl_FrontFacing ? ${vary(vname('COLOR', v.si))} : ${vary(vname('BCOLOR', v.si))})` : vary(vname(v.sem, v.si)); return cast(e, 'f', t); };
      c.output = i => `o${i}`; c.sysval = (s, t) => s === 'FACE' ? cast('uvec4(gl_FrontFacing ? 0xffffffffu : 0u)', 'u', t) : s === 'POSITION' ? cast('gl_FragCoord', 'f', t) : s === 'SAMPLEPOS' ? cast('vec4(.5)', 'f', t) : `${V[t]}(0)`;
      const b = body(fs, c), E = [], col = i => { const all = fs.props.FS_COLOR0_WRITES_ALL_CBUFS === '1', k = fs.outs.findIndex(v => v && v.sem === 'COLOR' && v.si === (all ? 0 : i)); return k < 0 ? null : `o${k}`; };
      for (let k = 0; k < 2; k++) for (let j = 0; j < 4; j++) if (key.clip >> k * 4 + j & 1) E.push(`if (v_clip${k}.${SW[j]} < 0.) discard;`);
      const zero = col(0); if (key.alpha !== 7 && zero) E.push(key.alpha === 0 ? 'discard;' : `if (!(${zero}.a ${['', '<', '==', '<=', '>', '!=', '>='][key.alpha]} u_fs.x)) discard;`);
      out.flat = [...needs.values()].some(Boolean); out.writes = 0; const one = (o, i, e, at, name) => { if (key.src) e = key.src === 2 ? 'vec4(1.)' : `vec4(1.) - (${e})`; out.writes |= 1 << i; L.push(`layout(location = ${at}) out ${V[o.t]} ${name};`); let x = cast(e, 'f', o.t); if (o.srgb) { const h = o.srgb === 1 ? 'tosrgb' : 'unsrgb'; help.add(h); x = `${h}(${x})`; } if (o.w) x = `(${x}).${o.w}`; E.push(`${name} = ${x};`); };
      if (key.dual === 2 && zero) {      // one weight for all colours, in alpha, instead of three: text with subpixels becomes text with grey edges
        const a = zero, b2 = col(1) || 'vec4(0.)', f = x => ({ 2: `${a}.rgb`, 3: `${a}.aaa`, 9: `${b2}.rgb`, 10: `${b2}.aaa`, 17: 'vec3(0.)', 18: `(1. - ${a}.rgb)`, 19: `(1. - ${a}.aaa)`, 25: `(1. - ${b2}.rgb)`, 26: `(1. - ${b2}.aaa)` })[x] || 'vec3(1.)'; E.push(`${a} = vec4(${a}.rgb * ${f(key.fs)}, dot(${f(key.fd)}, vec3(1. / 3.)));`);
      }
      key.outs.forEach((o, i) => { const e = o && col(i); if (e) one(o, i, e, key.dual === 1 ? '0, index = 0' : i, `c${i}_`); }); if (key.dual === 1 && key.outs[0]) one(key.outs[0], 0, col(1) || 'vec4(0.)', '0, index = 1', 'cb_');
      const z = fs.outs.findIndex(v => v && v.sem === 'POSITION'); if (z >= 0) E.push(`gl_FragDepth = o${z}.z;`);
      out.fs = [L, kindsHelp(), `void body() {\n${b.join('\n')}\n}`, `void main() {${fs.indIN ? fs.ins.map((v, i) => v ? ` I[${i}] = ${c.input(i, 'f')};` : '').join('') : ''} body(); ${E.join('\n')} }`].flat().join('\n');
    }
    function kindsHelp() { if (help.has('imulhi')) help.add('mulhi'); return [...Object.keys(HELP).filter(h => help.has(h)).map(h => HELP[h]), ...Object.values(kinds)]; }
    out.missing = [...missing]; out.ubo = { v: Object.keys(vs.consts).filter(b => ubo(vs, b)), f: Object.keys(fs.consts).filter(b => ubo(fs, b)) };
    return out;
  }
  return { parse, link };
})();
if (typeof module !== 'undefined') module.exports = TGSI;
