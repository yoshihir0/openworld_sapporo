/** Not one map here yet: offer the one around where the player is, or the map of Japan to choose on. */
import { cellUrl, placeId, squareAt, type Place } from '../world/cells';
import { downloadMap, waitingText } from '../world/saved';
import { openJapanPicker } from './japanPicker';

const CSS = `
.first { position: fixed; inset: 0; display: flex; align-items: center; justify-content: center; background: linear-gradient(160deg, #1b2240, #3a2250); color: #fff; font-family: 'Yu Gothic UI', Meiryo, sans-serif; pointer-events: auto; }
.first > div { width: min(520px, 92vw); padding: 28px; border-radius: 16px; background: rgba(14,16,28,0.9); text-align: center; }
.first h1 { margin: 0 0 14px; font-size: 28px; }
.first p { margin: 0 0 18px; font-size: 16px; line-height: 1.8; }
.first button { font: inherit; font-weight: 700; color: #fff; margin: 4px 6px; padding: 11px 22px; border: 0; border-radius: 10px; cursor: pointer; background: rgba(255,255,255,0.14); }
.first button.yes { background: linear-gradient(90deg, #ff4fa0, #ff7a59); }
.first button:disabled { opacity: 0.45; cursor: default; }
`;

export function showFirstMap(ui: HTMLElement) {
  ui.innerHTML = `<style>${CSS}</style><div class="first"><div><h1>CITY MAP</h1><p></p>
    <button class="yes" hidden>ダウンロードする</button><button class="pick">日本地図で選ぶ</button></div></div>`;
  const text = ui.querySelector('p')!;
  const yes = ui.querySelector<HTMLButtonElement>('.yes')!, pick = ui.querySelector<HTMLButtonElement>('.pick')!;
  const go = (p: Place) => (location.href = cellUrl(p.id, p.name)); // on to the title screen with it
  // Sapporo Odori, unless the browser says where the player is
  let here = { lat: 43.05393, lon: 141.34634 };
  pick.onclick = () => openJapanPicker(go, here);

  let busy = false;
  const offer = (question: string) => {
    if (busy) return;
    const square = squareAt(here.lat, here.lon);
    text.textContent = question;
    yes.hidden = false;
    yes.onclick = async () => {
      busy = true;
      yes.disabled = pick.disabled = true;
      try {
        go(await downloadMap(placeId(square.lat, square.lon), (s) => (text.textContent = waitingText(s))));
      } catch (err) {
        text.textContent = 'ダウンロードできませんでした: ' + (err instanceof Error ? err.message : String(err));
        busy = false;
        yes.disabled = pick.disabled = false;
      }
    };
  };
  const unknown = () => offer('地図がまだありません。現在地がわからないので、札幌・大通公園のあたり（2km四方）の地図をダウンロードしますか？');

  text.textContent = '地図がまだありません。現在地を調べています…（位置情報の利用を許可してください）';
  if (!navigator.geolocation) return unknown();
  // a permission question left unanswered never calls back
  const giveUp = setTimeout(unknown, 15000);
  navigator.geolocation.getCurrentPosition(
    ({ coords: { latitude: lat, longitude: lon } }) => {
      clearTimeout(giveUp);
      if (!(lat >= 20 && lat <= 46 && lon >= 122 && lon <= 154)) return unknown(); // as far as downloads go
      if (busy) return;
      here = { lat, lon };
      offer('地図がまだありません。現在地のまわり（2km四方）の地図をダウンロードしますか？（パソコンでは位置がずれることがあります。日本地図で確かめられます）');
    },
    () => {
      clearTimeout(giveUp);
      unknown();
    },
    { timeout: 15000, maximumAge: 600000 },
  );
}
