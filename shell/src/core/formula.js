/** Works out formulas such as "2 + 3 × sin(30)" for Calculator. No DOM and no eval. */

export class FormulaError extends Error {}
const refuse = (reason) => {
  throw new FormulaError(reason);
};

/** The sine of 180° is 0, and not 0.0000000000000001. */
const neat = (value) => (Math.abs(value) < 1 ? Number(value.toFixed(15)) : value);
const whole = (value) => Number.isInteger(value);

function factorial(value) {
  if (!whole(value) || value < 0) refuse('Only whole numbers have a factorial');
  let result = 1;
  for (let at = 2; at <= value && Number.isFinite(result); at++) result *= at;
  return result;
}

function root(value, degree) {
  if (!degree) refuse('There is no such root');
  if (value < 0 && whole(degree) && degree % 2) return -((-value) ** (1 / degree));
  if (value < 0) refuse('A negative number has no such root');
  const close = value ** (1 / degree);
  // The cube root of 27 is 3.
  return Math.round(close) ** degree === value ? Math.round(close) : close;
}

const functions = {
  sin: (x, turn) => neat(Math.sin(turn(x))),
  cos: (x, turn) => neat(Math.cos(turn(x))),
  tan(x, turn) {
    const cosine = neat(Math.cos(turn(x)));
    if (!cosine) refuse('This angle has no tangent');
    return neat(neat(Math.sin(turn(x))) / cosine);
  },
  'sin⁻¹': (x, _, back) =>
    Math.abs(x) > 1 ? refuse('Only from −1 to 1') : neat(back(Math.asin(x))),
  'cos⁻¹': (x, _, back) =>
    Math.abs(x) > 1 ? refuse('Only from −1 to 1') : neat(back(Math.acos(x))),
  'tan⁻¹': (x, _, back) => neat(back(Math.atan(x))),
  sinh: Math.sinh,
  cosh: Math.cosh,
  tanh: Math.tanh,
  'sinh⁻¹': Math.asinh,
  'cosh⁻¹': (x) => (x < 1 ? refuse('Only from 1 on') : Math.acosh(x)),
  'tanh⁻¹': (x) => (Math.abs(x) >= 1 ? refuse('Only between −1 and 1') : Math.atanh(x)),
  ln: (x) => (x <= 0 ? refuse('Only for numbers above 0') : Math.log(x)),
  log: (x) => (x <= 0 ? refuse('Only for numbers above 0') : Math.log10(x)),
  '√': (x) => root(x, 2),
  '∛': (x) => root(x, 3),
};
const names = Object.keys(functions).sort((a, b) => b.length - a.length);
const constants = { π: Math.PI, e: Math.E };

/** Cuts a formula into numbers, names and signs. */
export function tokensOf(text) {
  const tokens = [];
  let rest = text
    .replace(/[\s,]+/g, '')
    .replace(/[-–]/g, '−')
    .replace(/[*x]/g, '×')
    .replaceAll('/', '÷');
  while (rest) {
    const number = /^(?:\d+\.?\d*|\.\d+)(?:E−?\d+)?/.exec(rest)?.[0];
    const name = names.find((one) => rest.startsWith(one));
    const token = number ?? name ?? (rest.startsWith('mod') ? 'mod' : [...rest][0]);
    tokens.push(token);
    rest = rest.slice(token.length);
  }
  return tokens;
}

/** Numbers are written in more ways than one: ٣٫٥ is 3.5, and ١٬٠٠٠ is 1000. */
export const latin = (text) =>
  text
    .replace(/[٠-٩]/g, (digit) => digit.charCodeAt(0) - 0x660)
    .replaceAll('٫', '.')
    .replaceAll('٬', '');

/**
 * The value of a formula, or a FormulaError with a reason to show. Brackets that are still open
 * are closed at the end. 200 + 10% is 220, as people mean it.
 */
export function solve(text, { degrees = true } = {}) {
  const tokens = tokensOf(latin(text));
  const turn = (x) => (degrees ? (x * Math.PI) / 180 : x);
  const back = (x) => (degrees ? (x * 180) / Math.PI : x);
  let at = 0;
  /** True when the last value was a percentage of something: "10%". */
  let isShare = false;

  const primary = () => {
    const token = tokens[at++];
    if (token === undefined) refuse('Something is missing at the end');
    if (/^[\d.]/.test(token)) return Number(token.replace('E−', 'E-'));
    if (token in constants) return constants[token];
    if (token === '(') {
      const inner = sum();
      if (tokens[at] === ')') at++;
      else if (at < tokens.length) refuse('A bracket is missing');
      isShare = false;
      return inner;
    }
    if (Object.hasOwn(functions, token)) {
      // The root of 9 can be written without brackets.
      const inner = tokens[at] === '(' ? primary() : power();
      return functions[token](inner, turn, back);
    }
    return refuse('This is not a formula');
  };
  const postfix = () => {
    let value = primary();
    isShare = false;
    for (;;) {
      const token = tokens[at];
      if (token === '!') value = factorial(value);
      else if (token === '²') value **= 2;
      else if (token === '³') value **= 3;
      else if (token === '%') value /= 100;
      else return value;
      isShare = token === '%';
      at++;
    }
  };
  /** Binds to the right: 2^3^2 is 2^9. */
  const power = () => {
    const value = postfix();
    if (tokens[at] === '^') {
      at++;
      const exponent = signed();
      isShare = false;
      if (value < 0 && !whole(exponent)) refuse('A negative number has no such power');
      if (!value && exponent < 0) refuse('Nothing can be divided by 0');
      return value ** exponent;
    }
    if (tokens[at] === 'ʸ' && tokens[at + 1] === '√') {
      at += 2;
      const under = signed();
      isShare = false;
      return root(under, value);
    }
    return value;
  };
  const signed = () => {
    if (tokens[at] === '−') return (at++, -signed());
    if (tokens[at] === '+') return (at++, signed());
    return power();
  };
  const startsValue = (token) =>
    token !== undefined &&
    (/^[\d.(]/.test(token) || token in constants || Object.hasOwn(functions, token));
  const product = () => {
    let value = signed();
    for (;;) {
      const token = tokens[at];
      // 2π and 3(4 + 1) need no sign.
      const isHidden =
        startsValue(token) && !(/^[\d.]/.test(token) && /^[\d.]/.test(tokens[at - 1]));
      if (!isHidden && !['×', '÷', 'mod'].includes(token)) return value;
      if (!isHidden) at++;
      const next = isHidden ? power() : signed();
      isShare = false;
      if (token === '÷' || token === 'mod') {
        if (!next) refuse('Nothing can be divided by 0');
        // The rest has the sign of the divisor, as in mathematics.
        value = token === '÷' ? value / next : value - next * Math.floor(value / next);
      } else value *= next;
    }
  };
  const sum = () => {
    let value = product();
    while (tokens[at] === '+' || tokens[at] === '−') {
      const sign = tokens[at++] === '+' ? 1 : -1;
      isShare = false;
      const next = product();
      value += sign * (isShare ? value * next : next);
      isShare = false;
    }
    return value;
  };

  if (!tokens.length) refuse('Nothing to calculate');
  const value = sum();
  if (at < tokens.length)
    refuse(tokens[at] === ')' ? 'A bracket is missing' : 'This is not a formula');
  if (Number.isNaN(value)) refuse('This has no result');
  if (!Number.isFinite(value)) refuse('This number is too large');
  return value;
}

/** A number as Calculator writes it: 0.1 + 0.2 is 0.3, and 1.5E−9 for a very small one. */
export function written(value) {
  const short = Number(value.toPrecision(14));
  const text = Math.abs(short) >= 1e15 ? short.toExponential() : String(short);
  return text.replace('e+', 'E').replace('e-', 'E−').replace('e', 'E').replace('-', '−');
}

/** With a comma after each three digits, only for the eye. */
export const grouped = (text) =>
  text.replace(
    /(\d+)(\.\d*)?(E−?\d+)?/g,
    (_, digits, rest = '', power = '') => digits.replace(/\B(?=(\d{3})+$)/g, ',') + rest + power,
  );

/* ---------- One key after the other ---------- */

/**
 * `text` is what was typed. After "=" it is the result, and `above` the formula that gave it.
 * `problem` says why there is no result.
 */
export const newFormula = (text = '') => ({ text, above: '', done: false, problem: '' });

const MOST_SIGNS = 200;
const operators = ['+', '−', '×', '÷', '^', 'mod', 'ʸ√'];
const postfixes = ['²', '³', '!', '%'];
const NUMBER = /(?:\d+\.?\d*|\.\d+)(?:E−?\d*)?$/;
const opens = new Set(Object.keys(functions));

const endsWithValue = (text) => /[\d.)π²³!%]$/.test(text) || /(^|[^a-z])e$/.test(text);
const endsWithOperator = (text) => operators.find((one) => text.endsWith(one));
const openBrackets = (text) => text.split('(').length - text.split(')').length;

/** Takes one thing away: a digit, or a whole name such as "sin(". */
function shorter(text) {
  const name = [...opens, ''].map((one) => `${one}(`).find((one) => text.endsWith(one));
  if (name && name.length > 1) return text.slice(0, -name.length);
  const operator = endsWithOperator(text);
  return text.slice(0, -(operator?.length ?? 1));
}

/** 2+5 becomes 2+(−5), and that becomes 2+5 again. */
function changeSign({ text, done }, next) {
  if (!text) return next('(−');
  if (done && text.startsWith('−')) return next(text.slice(1));
  const value = /(\(−)?((?:\d+\.?\d*|\.\d+)(?:E−?\d+)?|[πe])\)?$/.exec(text);
  if (!value) return next(endsWithValue(text) ? `−(${text})` : `${text}(−`);
  const before = text.slice(0, value.index);
  if (value[1]) return next(before + value[2]);
  // A bracket or a function changes its sign as a whole.
  if (text.endsWith(')')) return next(`−(${text})`);
  if (before === '−') return next(value[2]);
  return next(before ? `${before}(−${value[2]})` : `−${value[2]}`);
}

/** The state after one key. `degrees` is for the result. */
export function pressFormula(state, key, options) {
  const { text, done } = state;
  const next = (value) =>
    value.length > MOST_SIGNS ? state : { ...newFormula(value), above: done ? '' : state.above };
  if (key === 'C') return newFormula();
  if (key === '=') {
    if (!text || done) return state;
    // An operator at the end waits for a number that never came.
    let formula = text;
    while (endsWithOperator(formula)) formula = shorter(formula);
    try {
      const result = written(solve(formula, options));
      return { text: result, above: formula, done: true, problem: '' };
    } catch (error) {
      if (!(error instanceof FormulaError)) throw error;
      return { ...state, problem: error.message };
    }
  }
  if (key === '⌫') return next(done ? '' : shorter(text));
  if (/^\d+$/.test(key)) {
    const start = done ? '' : text;
    const number = NUMBER.exec(start)?.[0] ?? '';
    if (number.replace(/E.*|\./g, '').length + key.length > 16 && !number.includes('E'))
      return state;
    return next(number === '0' ? start.slice(0, -1) + key : start + key);
  }
  if (key === '.') {
    const start = done ? '' : text;
    const number = NUMBER.exec(start)?.[0] ?? '';
    if (/[.E]/.test(number)) return state;
    return next(`${start}${number ? '' : '0'}.`);
  }
  // The power of ten in 6.02E23.
  if (key === 'E') {
    const number = NUMBER.exec(text)?.[0];
    return !number || number.includes('E') ? state : next(`${text}E`);
  }
  if (text.endsWith('E') && key === '−') return next(`${text}−`);
  if (key === '±') return changeSign(state, next);
  if (operators.includes(key)) {
    if (!text) return key === '−' ? next('−') : state;
    const last = endsWithOperator(text);
    if (last) {
      // 5 × −2 is allowed, and any other second operator takes the place of the first.
      if (key === '−' && ['×', '÷', '^', 'mod', 'ʸ√'].includes(last)) return next(text + key);
      let start = text;
      while (endsWithOperator(start)) start = shorter(start);
      return start && !start.endsWith('(') ? next(start + key) : state;
    }
    if (text.endsWith('(')) return key === '−' ? next(text + key) : state;
    return next(text + key);
  }
  if (postfixes.includes(key)) {
    if (!endsWithValue(text)) return state;
    return next((done && text.startsWith('−') ? `(${text})` : text) + key);
  }
  if (key === '1/x') {
    if (!text || !endsWithValue(text)) return next(`${text}1÷`);
    return next(`1÷(${text})`);
  }
  if (key === ')') return openBrackets(text) > 0 && endsWithValue(text) ? next(`${text})`) : state;
  if (key === '(') return next(`${done ? '' : text}(`);
  if (opens.has(key)) return next(done ? `${key}(${text})` : `${text}${key}(`);
  // A constant, or a number from the memory or the history.
  if (key in constants || /^−?[\d.]+(E−?\d+)?$/.test(key)) {
    const start = done ? '' : text;
    const isNumber = !(key in constants);
    const value = isNumber && key.startsWith('−') && start ? `(${key})` : key;
    // A number right after a number would be another number.
    return next(isNumber && endsWithValue(start) ? `${start}×${value}` : start + value);
  }
  return state;
}

/** The result so far, for the small line above, or '' when there is none yet. */
export function preview({ text, done }, options) {
  if (done || !text) return '';
  let formula = text;
  while (endsWithOperator(formula)) formula = shorter(formula);
  if (/^−?[\d.]*(E−?\d*)?$/.test(formula)) return '';
  try {
    return written(solve(formula, options));
  } catch {
    return '';
  }
}
