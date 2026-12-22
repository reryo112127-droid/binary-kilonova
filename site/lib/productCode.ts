/**
 * 作品ページに載せる「人が検索する形」の品番。
 *
 * FANZA の product_id は配信用の内部表記（ssis00260 / 1fns00249 / h_1472smkcx00003）で、
 * 利用者が検索する「SSIS-260」はページのどこにも無かった（2026-10-22 実測。品番から女優名を
 * 引くサイトは題名・URL にこの形を入れて品番検索の上位を取っている）。
 * MGS は 259LUXU-1875 のように数字プレフィクス付きで、検索されるのはプレフィクス無しの LUXU-1875 も多い。
 *
 * 変換できない形（英字と数字が入り混じる特殊な品番など）は null を返し、従来の表記のままにする。
 */
const FANZA_RE = /^(?:h_\d+|\d+)?([a-z]+)(\d+)([a-z]?)$/;
const MGS_RE = /^\d+([A-Z]+-\d+)$/;

export function searchCode(productId: string): string | null {
    const id = String(productId || '').trim();
    if (!id) return null;
    if (id.includes('-')) {
        const m = id.toUpperCase().match(MGS_RE);
        return m ? m[1] : null;
    }
    const m = id.toLowerCase().match(FANZA_RE);
    if (!m) return null;
    const [, letters, digits, suffix] = m;
    const num = String(Number(digits)).padStart(3, '0');
    return `${letters.toUpperCase()}-${num}${suffix.toUpperCase()}`;
}
