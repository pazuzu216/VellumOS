import { checkRollCount } from "../../../shared/src/rng/roll-budget";
// Parse the whole expression before drawing. Constant subexpressions can also
// be checked before a shake ticket or verifiable entropy is requested.
export class RollExpressionError extends Error {
    constructor(reason: string) { super('Syntax error: ' + reason); }
}
type Rng = { rollDice(count: number, sides: number): { values: number[] } };
type Op = (a: number, b: number) => number;
const ops = new Map<string, [number, Op]>([
    ['+', [1, (a,b)=>a+b]], ['-', [1, (a,b)=>a-b]], ['*', [2, (a,b)=>a*b]],
    ['/', [2, (a,b)=>a/b]], ['%', [2, (a,b)=>a%b]], ['^', [4, Math.pow]], ['**', [4, Math.pow]],
]);
const cot = (x:number) => 1/Math.tan(x);
const functions = new Map<string,(x:number)=>number>(Object.entries({
    cos:Math.cos, sin:Math.sin, tg:Math.tan, tan:Math.tan, ctg:cot, cot,
    arcsin:Math.asin, arcos:Math.acos, arctan:Math.atan, arcctg:(x:number)=>Math.PI/2-Math.atan(x),
    sinh:Math.sinh, cosh:Math.cosh, tanh:Math.tanh, coth:(x:number)=>Math.cosh(x)/Math.sinh(x),
    h:(x:number)=>x>=0?1:0, sgn:(x:number)=>x>=0?1:-1, abs:Math.abs, sqrt:Math.sqrt, ln:Math.log,
    exp:Math.exp, round:Math.round,
}));
function finite(n:number) {
    if (!Number.isFinite(n)) throw new RollExpressionError('The expression has no finite numeric result.');
    return n;
}
type Die = { start:number; end:number; count:number; sides:number; negative:boolean };
type Step = number | Die | ((stack:number[])=>void);

export function compileArithmetic(input:string, allowDice:boolean) {
    const src = input.trim();
    if (src.length > 16384) throw new RollExpressionError('Expression is too long.');
    const steps:Step[] = [];
    const dice = /(\d*)\s*[dt](?![a-z_])(?:\s*(\d+))?/iy;
    const lex = /(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?|[a-z_][a-z_0-9]*|\*\*|[()+*/^%-]/iy;
    let pos=0, diceCount=0;
    const skip = () => { while (pos<src.length && /\s/.test(src[pos])) pos++; };
    const bad = ():never => { throw new RollExpressionError('Expected a number, die, function or operator at position ' + (pos+1) + '.'); };
    function token() { skip(); lex.lastIndex=pos; return lex.exec(src)?.[0] ?? ''; }
    function close() { if(token()!==')') bad(); pos++; }
    function parse(min:number,depth:number):number|undefined {
        if (depth>128) throw new RollExpressionError('Expression is nested too deeply.');
        const t=token();
        dice.lastIndex=pos;
        const d=allowDice ? dice.exec(src) : null;
        let v:number|undefined;
        if (d) {
            const count=Number(d[1]||1), sides=Number(d[2]||6);
            diceCount+=count;
            checkRollCount(diceCount);
            if(!Number.isSafeInteger(sides)) throw new RollExpressionError('Die size is too large.');
            steps.push({start:pos,end:dice.lastIndex,count,sides,negative:src[pos-1]==='-'});
            pos=dice.lastIndex;
            // A final full stop is traditional syntax. Never consume a decimal suffix.
            if(src[pos]==='.' && !/[\p{L}\p{N}_.]/u.test(src[pos+1]||' ')) pos++;
        } else if(t==='-' || t==='+') {
            pos++; v=parse(3,depth+1);
            if(t==='-') { steps.push(stack=>stack.push(-stack.pop()!)); if(v!==undefined) v=-v; }
        } else if(t==='(') { pos++; v=parse(0,depth+1); close(); }
        else if(t && /^[.\d]/.test(t)) { pos+=t.length; v=finite(Number(t)); steps.push(v); }
        else if(t && /^[a-z_]/i.test(t)) {
            pos+=t.length;
            const name=t.toLowerCase();
            if(name==='pi' || name==='e') { v=name==='pi'?Math.PI:Math.E; steps.push(v); }
            else {
                const fn=functions.get(name);
                if(!fn || token()!=='(') return bad();
                pos++; v=parse(0,depth+1); close();
                steps.push(stack=>stack.push(finite(fn(stack.pop()!))));
                if(v!==undefined) v=finite(fn(v));
            }
        } else return bad();
        for (;;) {
            const op=token(), spec=ops.get(op);
            if(!spec || spec[0]<min) return v;
            pos+=op.length;
            const right=parse(spec[0]+(spec[0]===4?0:1),depth+1);
            if((op==='/' || op==='%') && right===0) throw new RollExpressionError('Division by zero.');
            const fn=spec[1];
            steps.push(stack=>{ const b=stack.pop()!, a=stack.pop()!; stack.push(finite(fn(a,b))); });
            v=v===undefined || right===undefined ? undefined : finite(fn(v,right));
        }
    }
    parse(0,0); skip(); if (pos!==src.length) bad();
    return (rng?:Rng) => {
        const stack:number[]=[], rolledValues:number[]=[], noteValues:number[]=[];
        let representativeSides=0, breakdown='', last=0;
        for(const step of steps) {
            if(typeof step==='number') stack.push(step);
            else if(typeof step==='function') step(stack);
            else {
                const {count,sides,start,end}=step;
                const values=count && sides ? rng!.rollDice(count,sides).values : [0];
                const replacement=values.join('+');
                breakdown+=src.slice(last,start)+(values.length>1 && !(src[start-1]==='(' && src[end]===')')?'('+replacement+')':replacement);
                last=end; representativeSides=Math.max(sides,representativeSides);
                noteValues.push(...values); rolledValues.push(...values.map(n=>step.negative?-n:n));
                stack.push(values.reduce((a,b)=>a+b,0));
            }
        }
        return {total:finite(stack[0]), breakdown:breakdown+src.slice(last), representativeSides:representativeSides||6, rolledValues,noteValues};
    };
}
