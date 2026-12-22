/**
 * 女優ごとの「素人名義（作中の名前）での出演作」索引 → data/amateur_alias_index.json
 *
 * MGS の素人作品は出演者欄が「ゆい 22歳 OL, 永原ゆい」のように役名と本名の並びになっている。
 * 女優ページの作品カード（lp/actress）は整形済みの出演者名しか持たないので、役名はここで生の値から拾う。
 * 女優ページの「女優名義／素人名義」の切り替えで、一覧のどれが素人名義かを見分けるのに使う。
 * 形式: { "女優名": [["品番", "役名"], ...] }（配信日の新しい順）
 *
 * データ源はローカル SQLite（D1 は読まない。他の静的キャッシュ生成と同じ）。
 *   node scripts/build_amateur_alias_index.mjs
 */
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = path.resolve(ROOT, '..');

const norm = (s) => String(s || '').trim().replace(/\s+/g, '');
// 役名は年齢入り（「千晴 22歳 工場勤務」）。本名は実在女優のホワイトリストに載っている名前だけ
const isRole = (s) => /\d+歳/.test(s);

function main() {
    const Database = require('better-sqlite3');
    const whitelist = new Set(JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'actress_whitelist.json'), 'utf-8')).map(norm));
    const index = {};
    let works = 0;
    for (const name of ['mgs', 'fanza']) {
        const file = path.join(REPO, 'data', `${name}.db`);
        if (!fs.existsSync(file)) { console.warn(`  ${name}.db が無いのでスキップ`); continue; }
        const db = new Database(file, { readonly: true });
        const rows = db.prepare(`SELECT product_id, actresses FROM products WHERE actresses LIKE '%歳%' ORDER BY sale_start_date DESC`);
        for (const r of rows.iterate()) {
            // 別名「澤村レイコ（高坂保奈美、高坂ますみ）」の括弧内では分割しない（lib/castSplit.ts と同じ）
            const tokens = String(r.actresses).replace(/（[^）]*）/g, m => m.replace(/[,、]/g, ' '))
                .split(/[,、]/).map(s => s.trim()).filter(Boolean);
            const role = tokens.find(isRole);
            const real = tokens.filter(t => !isRole(t) && whitelist.has(norm(t)));
            if (!role || !real.length) continue;
            works++;
            for (const n of real) {
                (index[n] ??= []).push([String(r.product_id), role]);
            }
        }
        db.close();
    }
    const json = JSON.stringify(index);
    console.log(`[素人名義] 作品 ${works}件・女優 ${Object.keys(index).length}人`);
    for (const t of [
        path.join(ROOT, 'data', 'amateur_alias_index.json'),
        path.join(ROOT, 'public', 'data', 'amateur_alias_index.json'),
    ]) {
        // 0件のときは既存を潰さない（他の静的キャッシュ生成と同じガード）
        if (!works && fs.existsSync(t)) { console.warn(`  ${path.basename(t)}: 生成結果が空のため既存ファイルを保持`); continue; }
        fs.mkdirSync(path.dirname(t), { recursive: true });
        fs.writeFileSync(t, json);
        console.log(`  → ${path.relative(REPO, t)} (${(json.length / 1024).toFixed(1)} KB)`);
    }
}

// 失敗してもデプロイは止めない（前回の索引が残る＝素人名義の欄が少し古いだけ）
try { main(); } catch (e) { console.error('失敗（既存の索引を使う）:', e.message); }
