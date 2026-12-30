import { randomUUID } from 'crypto';
import type { compileArithmetic } from './rollArithmetic';

// A short authenticated RND request prepares the roll. The WebSocket waits
// for the phone outside the HTTP roll queue, then resumes that exact program.
export interface PreparedGeneral {
    expanded: string;
    display?: string;
    run: ReturnType<typeof compileArithmetic>;
}
interface Slot {
    login: string;
    player: string;
    raw: string;
    ticket?: string;
    prepared?: PreparedGeneral;
}
const slots = new Map<string, Slot>();
export function openGeneralShake(login: string, player: string, raw: string) {
    const id = randomUUID();
    const slot: Slot = { login:login.toLowerCase(), player, raw };
    slots.set(id, slot);
    return { id, slot, close: () => slots.delete(id) };
}
export function lookupGeneralShake(id:string, login:string, player:string, raw:string) {
    const slot = slots.get(id);
    return slot && slot.login===login.toLowerCase() && slot.player===player && slot.raw===raw ? slot : undefined;
}
