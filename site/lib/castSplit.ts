import { filterActresses } from './actressFilter';

/**
 * 出演者欄を「実在の女優名（real）」と「素人名義・作中の名前（alias）」に分ける。
 * MGS の素人作品は「千晴 22歳 工場勤務, 永原ゆい」のように役名と本名が同じ欄に入っている。
 * 表示用の filterActresses は素人作品で通称を落とすので、名義を出すには生の値から拾い直す。
 * 作品ページ（答えの欄・出演者欄）と女優ページ（素人名義での出演作）で同じ分け方を使う。
 */
export function splitCast(product: Record<string, unknown>): { real: string[]; alias: string[] } {
    const raw = String(product.actresses || '');
    const filtered = filterActresses(raw || null, String(product.genres || '') || null, String(product.maker || '') || null) || '';
    const real = filtered.split(',').map(s => s.trim()).filter(Boolean);
    const strip = (s: string) => s.replace(/（[^）]*）|\([^)]*\)/g, '').trim();
    const realSet = new Set(real.map(strip));
    const alias = raw.replace(/（[^）]*）/g, m => m.replace(/[,、]/g, ' '))
        .split(/[,、]/).map(s => s.trim())
        .filter(s => s && !/^[＊*\-]+$/.test(s) && !realSet.has(strip(s)));
    return { real, alias: alias.slice(0, 3) };
}
