import { world, system, BlockPermutation, BlockVolume, StructureRotation, StructureMirrorAxis } from "@minecraft/server";
import { resolveLocation } from "./world/pointRegistry.js";
import { setWorldFlag, hasWorldFlag } from "./world/worldState.js";
import { runWhenLoaded } from "./world/loadedQueue.js";

// =====================================================================
// WORLD ACTIONS: they change the SHARED world (everyone sees the result).
// Acciones de mundo: cambian el mundo compartido.
//   spawn_entity  despawn  set_block  fill  place_structure  set_property
//   particle  world_sound  fireworks  broadcast  set_world_flag  clear_world_flag
//
// `at` is a registered point / location id ("grinch_arena") or { x, y, z }.
// `once: "key"` on any of them: runs only the first time in the whole world.
// Everything spawned carries the tags "quest:spawn" and "quest:<questId>" so it can be found again
// by TAG (never by saved entity ids: those do not work when the chunk is unloaded).
// =====================================================================

const str = (a, k) => typeof a[k] !== "string" ? [`${a.do}: '${k}' must be a string`] : [];
const at = (a, k = "at") => (typeof a[k] === "string" || (a[k] && typeof a[k].x === "number")) ? [] : [`${a.do}: '${k}' must be a point id or {x,y,z}`];
const noopOnce = (a) => a.once !== undefined && typeof a.once !== "string" ? [`${a.do}: 'once' must be a string`] : [];

/** Honour `once` (world-wide, stored as a world flag). */
function gate(a, fn) {
    if (a.once) {
        const key = `once:${a.once}`;
        if (hasWorldFlag(key)) return;
        setWorldFlag(key, true);
    }
    fn();
}

function place(ctx, a, key = "at") {
    const l = resolveLocation(a[key], a.dimension ?? ctx.player?.dimension?.id);
    return { loc: { x: l.x, y: l.y, z: l.z }, dim: world.getDimension(l.dimension), dimId: l.dimension, rot: l.rot };
}

const ROT = { 0: StructureRotation.None, 90: StructureRotation.Rotate90, 180: StructureRotation.Rotate180, 270: StructureRotation.Rotate270 };

export const WORLD_ACTIONS = {
    spawn_entity: {
        validate: a => [...str(a, "type"), ...at(a), ...noopOnce(a)],
        run: (ctx, a) => gate(a, () => {
            const { loc, dim, rot } = place(ctx, a);
            const count = Math.min(a.count ?? 1, 20);
            const spread = a.spread ?? 0;
            for (let i = 0; i < count; i++) {
                const pos = { x: loc.x + (spread ? (Math.random() - 0.5) * 2 * spread : 0), y: loc.y, z: loc.z + (spread ? (Math.random() - 0.5) * 2 * spread : 0) };
                runWhenLoaded(`spawn ${a.type}`, () => {
                    const e = dim.spawnEntity(a.type, pos);
                    e.addTag("quest:spawn");
                    e.addTag(`quest:${ctx.questId}`);
                    for (const t of a.tags ?? []) e.addTag(t);
                    if (a.name) e.nameTag = a.name;
                    if (rot) { try { e.setRotation(rot); } catch (err) { /* ignore */ } }
                    for (const [k, v] of Object.entries(a.props ?? {})) e.setProperty(k, v);
                });
            }
        }),
    },

    despawn: {
        validate: a => (a.tag || a.type) ? noopOnce(a) : ["despawn: needs 'tag' and/or 'type'"],
        run: (ctx, a) => gate(a, () => {
            const dim = world.getDimension(a.dimension ?? "minecraft:overworld");
            const q = { tags: a.tag ? [a.tag] : undefined, type: a.type };
            if (a.at) { const l = resolveLocation(a.at, dim.id); q.location = { x: l.x, y: l.y, z: l.z }; q.maxDistance = a.radius ?? 16; }
            for (const e of dim.getEntities(q)) {
                if (e.typeId === "minecraft:player") continue;
                try { a.kill ? e.kill() : e.remove(); } catch (err) { /* already gone */ }
            }
        }),
    },

    set_block: {
        validate: a => [...at(a), ...str(a, "block"), ...noopOnce(a)],
        run: (ctx, a) => gate(a, () => {
            const { loc, dim } = place(ctx, a);
            runWhenLoaded(`set_block ${a.block}`, () => {
                const block = dim.getBlock({ x: Math.floor(loc.x), y: Math.floor(loc.y), z: Math.floor(loc.z) });
                if (!block) throw new Error("chunk not loaded");
                block.setPermutation(BlockPermutation.resolve(a.block, a.states ?? {}));
            });
        }),
    },

    fill: {
        validate: a => [...at(a, "from"), ...at(a, "to"), ...str(a, "block"), ...noopOnce(a)],
        run: (ctx, a) => gate(a, () => {
            const f = place(ctx, a, "from"), t = place(ctx, a, "to");
            const fl = (v) => ({ x: Math.floor(v.x), y: Math.floor(v.y), z: Math.floor(v.z) });
            const A = fl(f.loc), B = fl(t.loc);
            const vol = (Math.abs(A.x - B.x) + 1) * (Math.abs(A.y - B.y) + 1) * (Math.abs(A.z - B.z) + 1);
            if (vol > 32768) throw new Error(`fill volume ${vol} is too big (max 32768)`);
            runWhenLoaded(`fill ${a.block}`, () => {
                f.dim.fillBlocks(new BlockVolume(A, B), BlockPermutation.resolve(a.block, a.states ?? {}));
            });
        }),
    },

    place_structure: {
        validate: a => [...str(a, "name"), ...at(a), ...noopOnce(a)],
        run: (ctx, a) => gate(a, () => {
            const { loc, dim } = place(ctx, a);
            runWhenLoaded(`structure ${a.name}`, () => {
                world.structureManager.place(a.name, dim, { x: Math.floor(loc.x), y: Math.floor(loc.y), z: Math.floor(loc.z) }, {
                    rotation: ROT[a.rotation ?? 0] ?? StructureRotation.None,
                    mirror: a.mirror === "x" ? StructureMirrorAxis.X : a.mirror === "z" ? StructureMirrorAxis.Z : undefined,
                    includeEntities: a.entities ?? true,
                });
            });
        }),
    },

    set_property: {
        validate: a => [...str(a, "name"), ...((a.tag || a.type) ? [] : ["set_property: needs 'tag' and/or 'type'"])],
        run: (ctx, a) => {
            const dim = world.getDimension(a.dimension ?? "minecraft:overworld");
            const q = { tags: a.tag ? [a.tag] : undefined, type: a.type };
            if (a.at) { const l = resolveLocation(a.at, dim.id); q.location = { x: l.x, y: l.y, z: l.z }; q.maxDistance = a.radius ?? 64; }
            for (const e of dim.getEntities(q)) {
                try { e.setProperty(a.name, a.value); } catch (err) { console.warn(`[Quests] set_property ${a.name} on ${e.typeId}: ${err}`); }
            }
            if (a.revertAfter > 0) {
                system.runTimeout(() => {
                    for (const e of dim.getEntities(q)) { try { e.setProperty(a.name, a.revertTo ?? false); } catch (err) { /* gone */ } }
                }, a.revertAfter);
            }
        },
    },

    particle: {
        validate: a => [...str(a, "name"), ...at(a)],
        run: (ctx, a) => {
            const { loc, dim } = place(ctx, a);
            const n = Math.min(a.count ?? 1, 50);
            for (let i = 0; i < n; i++) {
                const p = n > 1 ? { x: loc.x + (Math.random() - 0.5) * (a.spread ?? 1), y: loc.y + Math.random() * (a.spread ?? 1), z: loc.z + (Math.random() - 0.5) * (a.spread ?? 1) } : loc;
                if (a.to === "player") ctx.player.spawnParticle(a.name, p); else dim.spawnParticle(a.name, p);
            }
        },
    },

    world_sound: {
        validate: a => [...str(a, "name"), ...at(a)],
        run: (ctx, a) => { const { loc, dim } = place(ctx, a); dim.playSound(a.name, loc, { volume: a.volume ?? 1, pitch: a.pitch ?? 1 }); },
    },

    fireworks: {
        validate: a => at(a),
        run: (ctx, a) => {
            const { loc, dim } = place(ctx, a);
            const count = Math.min(a.count ?? 5, 30), every = a.interval ?? 20, spread = a.spread ?? 4;
            for (let i = 0; i < count; i++) {
                system.runTimeout(() => {
                    try { dim.spawnEntity("minecraft:fireworks_rocket", { x: loc.x + (Math.random() - 0.5) * 2 * spread, y: loc.y, z: loc.z + (Math.random() - 0.5) * 2 * spread }); } catch (e) { /* unloaded */ }
                }, i * every);
            }
        },
    },

    broadcast: { validate: a => str(a, "text"), run: (ctx, a) => world.sendMessage(a.text) },
    set_world_flag: { validate: a => str(a, "flag"), run: (ctx, a) => setWorldFlag(a.flag, true) },
    clear_world_flag: { validate: a => str(a, "flag"), run: (ctx, a) => setWorldFlag(a.flag, false) },
};
