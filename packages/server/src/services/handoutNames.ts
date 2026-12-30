import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import * as path from 'path';
import { writeFileAtomically } from './atomicFileWrite';

interface Delivery {
    login: string;
    name: string;
    revision: number;
    original: string;
    alias: string | null;
    aliasRevision: number;
}
interface RecordName {
    id: string;
    name: string;
    revision: number;
    deliveries: Delivery[];
}
interface Context {
    game: string;
    created: string;
    gm: string;
    login: string;
    accepts: (login: string) => boolean;
}

function reject(status: number, message: string): never {
    throw Object.assign(new Error(message), { status });
}

function title(value: unknown): string {
    if (typeof value !== 'string' || !value.trim() || value.length > 255 || /[\x00-\x1f]/.test(value)) {
        reject(400, 'Invalid handout name');
    }
    return value.trim();
}

// Both server ports share the same data root. Serialize read-modify-write per game.
const pending = new Map<string, Promise<void>>();
export async function handoutNames(root: string, ctx: Context, input: any) {
    const { login, gm, game, created } = ctx;
    const key = createHash('sha256').update(JSON.stringify([game, created, gm])).digest('hex');
    const file = path.resolve(root, 'handout-names-' + key + '.json');
    const prior = pending.get(file);
    let done!: () => void;
    const lock = new Promise<void>(resolve => { done = resolve; });
    pending.set(file, lock);
    try {
        await prior;
        let rows: RecordName[] = [];
        try {
            rows = JSON.parse(await fs.readFile(file, 'utf8'));
        } catch (error: any) {
            if (error.code !== 'ENOENT') throw error;
        }
        if (!ctx.accepts(login) || input.game !== game || input.gm !== gm) reject(403, 'Game changed');
        const changed = new Set<string>();
        const keeper = login === gm;
        const project = (row: RecordName) => {
            const { id, name, revision } = row;
            if (keeper) return { id, name, revision };
            const delivery = row.deliveries.find(d => d.login === login);
            return delivery ? { id, ...delivery } : null;
        };
        if (input.action === 'sync') {
            return { rows: rows.map(project).filter(Boolean), changed };
        }

        const { id, action } = input;
        if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(id)) reject(400, 'Invalid handout');
        let row = rows.find(r => r.id === id);
        if (action === 'alias') {
            const delivery = row?.deliveries.find(d => d.login === login);
            if (!row || !delivery || keeper) reject(403, 'Not a recipient');
            if (input.aliasRevision !== delivery.aliasRevision) reject(409, 'Name changed. Reopen and try again.');
            delivery.alias = input.name === null ? null : title(input.name);
            delivery.aliasRevision++;
            changed.add(login);
        } else {
            if (!keeper || !['rename', 'distribute'].includes(action)) reject(403, 'Game GM required');
            const name = title(input.name);
            if ((row?.revision || 0) !== input.revision) reject(409, 'Name changed. Reopen and try again.');
            if (!row) {
                row = { id, name, revision: 0, deliveries: [] };
                rows.push(row);
            }
            const deliveries = row.deliveries;
            const add = (who: unknown, original: string) => {
                if (typeof who !== 'string' || who === gm || !ctx.accepts(who)) return;
                if (!deliveries.some(d => d.login === who)) {
                    deliveries.push({ login: who, original, name: original, revision: 0, alias: null, aliasRevision: 0 });
                }
            };
            if (!row.revision && Array.isArray(input.legacy)) {
                for (const who of input.legacy) add(who, title(input.previous));
            }
            const selected = new Set<string>(Array.isArray(input.recipients) ? input.recipients : []);
            if (action === 'distribute') {
                if (!selected.size || [...selected].some(who => typeof who !== 'string' || who === gm || !ctx.accepts(who))) {
                    reject(400, 'Invalid recipients');
                }
                for (const who of selected) add(who, '');
            }
            row.name = name;
            row.revision++;
            changed.add(gm);
            for (const d of row.deliveries) {
                if (action === 'distribute' && !selected.has(d.login)) continue;
                d.name = name;
                d.revision = row.revision;
                if (ctx.accepts(d.login)) changed.add(d.login);
            }
        }
        await writeFileAtomically({ transactionRoot: root, targetPath: file, buffer: Buffer.from(JSON.stringify(rows)) });
        return { rows: [project(row)], changed };
    } finally {
        done();
        if (pending.get(file) === lock) pending.delete(file);
    }
}
