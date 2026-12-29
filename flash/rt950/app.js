import { webImage, withOwnerSSB, sourceURL, copyPatch, withVoice, URL_ETSI } from "./rosa.js?v=rosa150e-udn8";
import { render } from "./text.js";
import { selector } from "../radtel.js";
const BAUD_RATE = 115200;
const BLOCK_SIZE = 1024;
const IMAGE_HEADER_OFFSET = 992;
const IMAGE_HEADER_SIZE = 32;
const ACK_SEQUENCE = 0x06;
const START = 0xaa;
const END = 0x55;

const command = { identify: 0x0a, imageHeader: 0x02, blockCount: 0x04, block: 0x03, finish: 0x45 };
const elements = Object.fromEntries(['firmware-file', 'experimental-button', 'file-details', 'connect-button', 'disconnect-button', 'connection-status', 'flash-button', 'progress', 'progress-label', 'activity-log', 'clear-log-button'].map((id) => [id, document.getElementById(id)]));

const normalImage = document.getElementById('web-image');
const voiceFile = document.getElementById('voice-file');
const voiceRemove = document.getElementById('voice-remove');
const voiceDownload = document.getElementById('voice-download');
const voiceStatus = document.getElementById('voice-status');
voiceDownload.href = URL_ETSI;
let voice = null;
let retryPatch = null;
function clearRetryPatch() {
  retryPatch?.fill(0);
  retryPatch = null;
}
function currentPatch() {
  if (imageKind === 'ssb') return copyPatch(firmware, radioLang);
  return retryPatch?.slice() ?? null;
}
const ownerFile = document.getElementById('ssb-file');
const edition = document.getElementById('edition-name');
const radioLanguage = document.getElementById('rosa-language');
const sourceLink = document.querySelector('.source-link');
const webReleaseReady = document.documentElement.dataset.rosa === 'ready';
let imageKind = '';
const names = {
  es: ['Instala Rosa con Chrome o Edge, sin cuenta.', 'Idioma de la página', 'Edición web · Sin SSB', 'SSB verificado · USB, LSB y CW', 'Usar Rosa sin SSB', 'Parche SSB opcional', 'Elige el .BTF original de tu RT-950 Pro para habilitar USB, LSB y CW. El archivo se procesa en tu navegador y no se sube.', 'Elegir firmware original', 'Código fuente · GPLv3 (ZIP)', 'Otras opciones de instalación', 'Preparando imagen…', 'No seleccionada', 'Sin SSB', 'Con SSB', 'Idioma de la radio'],
  en: ['Install Rosa in Chrome or Edge. No account required.', 'Page language', 'Web edition · No SSB', 'SSB verified · USB, LSB and CW', 'Use Rosa without SSB', 'Optional SSB patch', 'Select your original RT-950 Pro .BTF to enable USB, LSB and CW. The file stays in your browser.', 'Choose original firmware', 'Source code · GPLv3 (ZIP)', 'Other installation options', 'Preparing image…', 'Not selected', 'No SSB', 'With SSB', 'Radio language'],
  ja: ['Chrome または Edge からアカウントなしでインストール。', '表示言語', 'ウェブ版 · SSB なし', 'SSB 確認済み · USB、LSB、CW', 'SSB なしの Rosa に戻す', 'SSB パッチ（任意）', 'USB、LSB、CW には RT-950 Pro 純正の .BTF が必要です。ファイルは端末内のみで処理されます。', '純正ファームウェアを選択', 'ソースコード · GPLv3 (ZIP)', 'その他の方法', '準備中…', '未選択', 'SSB なし', 'SSB あり', '無線機の言語'],
  ko: ['Chrome 또는 Edge에서 계정 없이 설치하세요.', '페이지 언어', '웹 버전 · SSB 없음', 'SSB 확인됨 · USB, LSB, CW', 'SSB 없이 사용', '선택 사항 · SSB 패치', 'USB, LSB, CW를 사용하려면 RT-950 Pro 정품 .BTF를 선택하세요. 파일은 브라우저 안에서만 처리됩니다.', '정품 펌웨어 선택', '소스 코드 · GPLv3 (ZIP)', '기타 설치 옵션', '준비 중…', '선택 안 됨', 'SSB 없음', 'SSB 포함', '무전기 언어'],
  ru: ['Установка Rosa в Chrome или Edge без учётной записи.', 'Язык страницы', 'Веб-версия · Без SSB', 'SSB проверен · USB, LSB и CW', 'Выбрать Rosa без SSB', 'Дополнительный патч SSB', 'Выберите оригинальный файл .BTF для RT-950 Pro, чтобы включить USB, LSB и CW. Файл обрабатывается в браузере.', 'Открыть исходную прошивку', 'Исходный код · GPLv3 (ZIP)', 'Другие варианты установки', 'Подготовка…', 'Не выбрано', 'Без SSB', 'С SSB', 'Язык радиостанции'],
};
let strings;
let port;
let connecting = false;
let firmware;
let busy = false;
let loading = false;
let pendingBytes = new Uint8Array();
let words;
const isES = () => document.documentElement.lang === 'es';
const choice = selector("rt950", () => {
  if (imageKind === 'web' || imageKind === 'ssb') {
    showSelection(rosaLabel(imageKind));
    updateControls();
  } else {
    elements['firmware-file'].value = '';
    selectFirmware(null, null);
  }
}, code => {
  words = render(code);
  document.getElementById('source-status').textContent = {
    es: 'GPLv3 · Código fuente pendiente de publicación',
    en: 'GPLv3 · Source archive pending',
    ja: 'GPLv3 · ソースコードは公開準備中です',
    ko: 'GPLv3 · 소스 코드 공개 준비 중',
    ru: 'GPLv3 · Исходный код ожидает публикации',
  }[code];
  document.getElementById('pending-info').textContent = {
    es: 'Descarga web pendiente. Puedes instalar un archivo .BTF local.',
    en: 'Web download pending. You can install a local .BTF file.',
    ja: 'ウェブ版は準備中です。ローカルの .BTF ファイルを使用できます。',
    ko: '웹 다운로드를 준비 중입니다. 로컬 .BTF 파일로 설치할 수 있습니다.',
    ru: 'Загрузка с сайта готовится. Можно установить локальный файл .BTF.',
  }[code];
  strings = names[code] || names.en;
  document.getElementById('rosa-language-label').textContent = strings[14];
  document.getElementById('voice-title').textContent = isES() ? 'Voz TETRA opcional' : 'Optional TETRA voice';
  document.getElementById('voice-help').textContent = isES()
    ? 'Elige el ZIP original de ETSI sin descomprimir o un archivo tetra_tables.bin. Los archivos se quedan en este navegador.'
    : 'Choose the original ETSI ZIP without extracting it, or select tetra_tables.bin. Files stay in this browser.';
  voiceDownload.textContent = isES() ? 'Descargar el ZIP de ETSI' : 'Download the ZIP from ETSI';
  document.getElementById('voice-label').textContent = isES() ? 'Elegir ZIP o BIN' : 'Choose ZIP or BIN';
  voiceRemove.textContent = isES() ? 'Quitar tablas' : 'Remove tables';
  document.getElementById('rosa-changes').textContent = {
    es: 'Pulsa * y luego 7 para escanear el VFO activo o la zona seleccionada. El escaneo se detiene al abrirse el squelch. En YSF DN, el micrófono interno reduce el ruido de fondo sin recortar el inicio de las palabras. YSF VW mejora la sincronización al recibir y conserva el inicio de la voz al transmitir en baja potencia con el hotspot de 430/432 MHz. P25 reparte el trabajo de codificación para evitar cortes al hablar. NXDN48 y NXDN96 mantienen estable la pantalla y recuperan la sincronía tras perder un bloque sin volver a sintonizar. Al recibir DMR, el volumen sube más despacio entre sílabas y se recupera durante los silencios para que se entienda la voz baja. En DMR, el filtro reduce el ruido del micrófono en las pausas y conserva consonantes suaves en directo y con el hotspot calibrado. Si el repetidor descarta un bloque de voz, Rosa atenúa la última sílaba durante un máximo de 60 ms. Rosa Link recupera paquetes DMR que llegan tarde al principio y al final de una llamada y ajusta el volumen de forma gradual. En TETRA, «Reloj TMO CRC OK» confirma la sincronía de dos grupos de ráfagas. Para oír voz en claro hacen falta señalización válida y tablas locales. Desde la pantalla principal usa OK → 4 para P25 fase 2, OK → 5 para TMO y OK → 6 para DMO. Elige Genderfluid en Ajustes → Tema. Se conservan la cascada de Rosa Link, el dúplex UHF y CB en FM. RX de 0,150 a 999 MHz, digital desde 18 MHz. TX OFF indica un destino inactivo. TX en UHF hasta 520 MHz según calibración. Empieza en baja potencia. Se han comunicado apagados en alta.',
    en: 'Press * then 7 to scan the active VFO or selected zone. Scanning pauses when squelch opens. YSF DN reduces background noise from the internal microphone while preserving the start of each word. YSF VW improves receive timing and keeps the first words of a call on the low-power 430/432 MHz hotspot pair. P25 spreads voice encoding across audio blocks to prevent cutouts while speaking. NXDN48 and NXDN96 keep the display steady and recover from a missed block without retuning. On DMR reception, volume rises more slowly between syllables and recovers during quiet gaps to keep soft speech audible. The DMR filter reduces microphone noise, preserves soft consonants and sends standard silence during pauses on direct calls and the calibrated hotspot. If the repeater drops a voice block, Rosa fades the last sound over up to 60 ms. Rosa Link recovers late DMR packets at call boundaries and adjusts playback gain gradually. In TETRA, “TMO clock CRC OK” confirms timing across two sets of bursts. Clear speech requires valid signaling and local codebooks. From the home screen use OK → 4 for P25 Phase 2, OK → 5 for TMO and OK → 6 for DMO. Select Genderfluid in Settings → Theme. The Rosa Link waterfall, UHF duplex and FM on CB remain available. RX covers 0.150–999 MHz, digital from 18 MHz. TX OFF marks an inactive target. UHF TX up to 520 MHz depends on calibration. Start at low power. Users have reported shutdowns on high.',
    ja: '*、7 の順に押すと、使用中の VFO または選択中のゾーンをスキャンします。スケルチが開くとスキャンは一時停止します。YSF DN では、話し始めの音声を保ちながら内蔵マイクの背景ノイズを低減します。 YSF VW の受信同期を改善し、430/432 MHz のホットスポットで低出力送信するときに話し始めの音声が欠けにくくなりました。 P25では音声の処理負荷を分散し、送信中の音切れを抑えます。NXDN48とNXDN96では表示のちらつきを防ぎ、ブロック欠落時も再同調せずに同期を回復します。 DMR受信時の音量は音節の間ではゆっくり上がり、無音区間で回復します。小さな声も聞き取りやすくなります。 DMR の直接通信と調整済みホットスポットでは、マイクの雑音を抑えながら弱い子音を残し、発話の合間に標準の無音フレームを送ります。中継局が音声ブロックの欠落を示した場合、直前の音を最大 60 ミリ秒かけて減衰させます。Rosa Link は通話の開始時と終了時に遅れた DMR パケットを復元し、音量を滑らかに調整します。TETRA の「TMO clock CRC OK」は独立した二つのバースト群で時刻の一致を確認したことを示します。平文音声には同期と手元のコードブックが必要です。ホーム画面で OK → 4 は P25 フェーズ 2、OK → 5 は TMO、OK → 6 は DMO の受信です。設定のテーマから Genderfluid を選べます。Rosa Link のウォーターフォール、UHF デュプレックス、CB の FM に対応。受信は 0.150～999 MHz、デジタルは 18 MHz から。TX OFF は送信不可。UHF 送信は校正により最大 520 MHz。高出力では電源断の報告があるため、低出力からお試しください。',
    ko: '* 키와 7 키를 차례로 누르면 현재 VFO 또는 선택한 존을 스캔합니다. 스켈치가 열리면 스캔이 일시 정지됩니다. YSF DN에서 첫 음절을 유지하면서 내장 마이크의 배경 잡음을 줄입니다. YSF VW 수신 동기화를 개선하고 430/432 MHz 핫스폿에서 저출력으로 송신할 때 첫 음절이 잘리지 않도록 했습니다. P25는 음성 처리 부하를 분산해 송신 중 끊김을 줄입니다. NXDN48과 NXDN96은 화면 깜박임을 줄이고 블록이 누락되어도 주파수를 다시 맞추지 않고 동기를 복구합니다. DMR 수신 시 음절 사이에서는 볼륨이 천천히 올라가고 무음 구간에서 회복되어 작은 목소리도 잘 들립니다. DMR 직접 통신과 보정된 핫스폿에서 마이크 잡음을 줄이고 약한 자음을 살립니다. 말이 없는 구간에는 표준 무음 프레임을 전송합니다. 중계기가 음성 블록 손실을 알리면 마지막 소리를 최대 60ms 동안 서서히 줄입니다. Rosa Link가 통화 시작과 종료 시 늦게 도착한 DMR 패킷을 복구하고 재생 음량을 부드럽게 조절합니다. TETRA의 ‘TMO clock CRC OK’는 별도의 두 버스트 그룹에서 시간 동기화를 확인했다는 뜻입니다. 암호화되지 않은 음성에는 동기화와 로컬 코드북이 필요합니다. 홈 화면에서 OK → 4는 P25 페이즈 2, OK → 5는 TMO, OK → 6은 DMO 수신입니다. 설정의 테마에서 Genderfluid를 선택하세요. Rosa Link 워터폴, UHF 듀플렉스 및 CB의 FM을 지원합니다. 수신은 0.150~999 MHz, 디지털은 18 MHz부터입니다. TX OFF는 송신 불가입니다. UHF 송신은 교정에 따라 최대 520 MHz입니다. 고출력에서 전원이 꺼진 사례가 있으니 저출력으로 시작하세요.',
    ru: 'Нажмите *, затем 7 для сканирования активного VFO или выбранной зоны. При открытии шумоподавителя сканирование приостанавливается. В YSF DN снижен фоновый шум встроенного микрофона с сохранением начала слов. В режиме YSF VW улучшена синхронизация при приёме. При передаче на малой мощности через хотспот 430/432 МГц сохраняется начало фразы. В P25 обработка речи распределена по блокам, чтобы избежать обрывов передачи. В NXDN48 и NXDN96 экран не мигает, а при потере блока приёмник восстанавливает синхронизацию без повторной настройки частоты. При приёме DMR громкость растёт медленнее между слогами и восстанавливается в паузах, чтобы тихая речь оставалась разборчивой. В прямом режиме DMR и с откалиброванным хотспотом фильтр снижает шум микрофона и сохраняет тихие согласные. В паузах передаются стандартные кадры тишины. Если ретранслятор сообщает о потере блока речи, последний звук плавно затихает за время до 60 мс. Rosa Link восстанавливает запоздавшие пакеты DMR в начале и конце вызова и плавно регулирует громкость. В TETRA надпись «TMO clock CRC OK» подтверждает совпадение времени по двум группам пакетов. Для открытой речи нужны синхронизация и локальные таблицы. На главном экране выберите OK → 4 для P25 фазы 2, OK → 5 для TMO или OK → 6 для DMO. Тема Genderfluid доступна в настройках. Сохранены водопад Rosa Link, дуплекс на UHF и FM на CB. Приём 0,150–999 МГц, цифровые режимы от 18 МГц. TX OFF означает запрет передачи. Передача UHF до 520 МГц зависит от калибровки. Начните с малой мощности. На высокой возможны отключения.',
  }[code];
  ['.lead', '#language-label', '#edition-name', null, '#web-image', '#ssb-heading',
    '#ssb-help', '#ssb-label', '.source-link', '#other-label'].forEach((selector, i) => {
    if (selector) document.querySelector(selector).textContent = strings[i];
  });
  const copy = {
    en: ['Experimental firmware notes', 'Close the CPS. Turn on the radio in Update mode and connect the USB cable.', 'Install on the RT-950 Pro?', 'This replaces the firmware. Keep the cable connected until the radio restarts.', 'Cancel', 'Install'],
    es: ['Detalles de la versión experimental', 'Cierra el CPS y conecta el cable USB. Enciende la radio en modo Update.', '¿Instalar en la RT-950 Pro?', 'Se reemplazará el firmware. Mantén la radio encendida y el cable conectado hasta el reinicio.', 'Cancelar', 'Instalar'],
    ja: ['試験版の詳細', 'CPSを終了し、無線機をUpdateモードで起動してUSBで接続します。', 'RT-950 Proにインストールしますか？', 'ファームウェアを上書きします。再起動まで接続を維持してください。', 'キャンセル', 'インストール'],
    ko: ['실험 버전 세부 정보', 'CPS를 닫고 Update 모드에서 무전기를 켠 후 USB로 연결하세요.', 'RT-950 Pro에 설치할까요?', '펌웨어를 덮어씁니다. 재시작할 때까지 연결을 유지하세요.', '취소', '설치'],
    ru: ['Об экспериментальной версии', 'Закройте CPS. Включите режим Update и подключите кабель USB.', 'Установить на RT-950 Pro?', 'Прошивка будет заменена. Не отключайте кабель до перезапуска.', 'Отмена', 'Установить'],
  }[code];
  ['note-title','connect-hint','confirm-title','caution','cancel','proceed'].forEach((id, i) => {
    document.getElementById(id).textContent = copy[i];
  });
  document.querySelectorAll('.step h2').forEach(node => {
    node.textContent = node.textContent.replace(/^\d+[.、]\s*/, '');
  });
  const [title, notices] = {
    en: ['Credits and licenses', 'Sources and notices'],
    es: ['Créditos y licencias', 'Fuentes y avisos de licencia'],
    ja: ['クレジットとライセンス', 'ソースとライセンス表記'],
    ko: ['제작진 및 라이선스', '소스 및 라이선스 고지'],
    ru: ['Авторы и лицензии', 'Исходный код и уведомления'],
  }[code];
  document.querySelector('#credits summary').textContent = title;
  document.querySelector('#credits p a').textContent = notices;
  elements['file-details'].textContent = words[0];
  elements['progress-label'].textContent = words[1];
  if (!port) elements['connection-status'].textContent = words[2];
  if (!elements['activity-log'].textContent.includes("\n")) elements['activity-log'].textContent = words[3];
});

// A link with a SHA-256 pin selects local-file mode exclusively.
const pin = new URLSearchParams(location.hash.slice(1)).get('sha256');
const note = document.getElementById('release-note');
if (pin !== null) {
  document.querySelector(".notes").hidden = true;
  document.getElementById('rosa-release').hidden = true;
  document.getElementById('other-images').open = true;
  document.querySelector('.lead').hidden = true;
  note.hidden = false;
  note.textContent = document.documentElement.lang === 'es'
    ? 'Selecciona el archivo .btf indicado. Se verificará en este navegador.'
    : 'Select the matching .btf file to verify it locally.';
  elements['experimental-button'].hidden = true;
}
async function verifiedImage(buffer) {
  const data = new Uint8Array(buffer);
  if (data.length < 1024 || data.length > 0xbd000 ||
      new TextDecoder().decode(data.slice(992, 998)) !== 'RT-950')
    throw Error('Invalid RT-950 Pro .btf file');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  const hash = Array.from(digest, b => b.toString(16).padStart(2, '0')).join('');
  if (pin !== null && hash !== pin.toLowerCase()) throw Error('SHA-256 mismatch');
  log('SHA-256 ' + hash);
  return data;
}

function log(message) {
  const timestamp = new Date().toLocaleTimeString();
  elements['activity-log'].textContent += `\n[${timestamp}] ${message}`;
  elements['activity-log'].scrollTop = elements['activity-log'].scrollHeight;
}

function crc16Xmodem(bytes) {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc;
}

function makeFrame(commandId, sequence, payload = new Uint8Array()) {
  if (payload.length > 0xffff) throw new Error('Frame payload is too large.');
  const frame = new Uint8Array(6 + payload.length + 3);
  if (!Number.isInteger(sequence) || sequence < 0 || sequence > 0xffff) throw new Error('Frame sequence is out of range.');
  frame.set([START, commandId, sequence >> 8, sequence & 0xff, payload.length >> 8, payload.length & 0xff]);
  frame.set(payload, 6);
  const crc = crc16Xmodem(frame.subarray(1, 6 + payload.length));
  frame[6 + payload.length] = crc >> 8;
  frame[7 + payload.length] = crc & 0xff;
  frame[8 + payload.length] = END;
  return frame;
}

function concat(left, right) {
  const result = new Uint8Array(left.length + right.length);
  result.set(left); result.set(right, left.length);
  return result;
}

async function readExactly(length, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (pendingBytes.length < length) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error(`Timed out waiting for ${length} response bytes.`);
    const reader = port.readable.getReader();
    let timeout;
    try {
      const read = reader.read();
      const timeoutPromise = new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('Timed out waiting for the radio response.')), remaining); });
      const { value, done } = await Promise.race([read, timeoutPromise]);
      if (done) throw new Error('Serial connection closed by the radio.');
      if (value) pendingBytes = concat(pendingBytes, value);
    } finally {
      clearTimeout(timeout);
      reader.releaseLock();
    }
  }
  const result = pendingBytes.slice(0, length);
  pendingBytes = pendingBytes.slice(length);
  return result;
}

async function expectAck(commandId) {
  let response = await readExactly(9);
  // Update mode may leave a bootloader beacon in the receive queue.
  for (let n=0; commandId===command.identify && response[1]===0x42 && n<32; n++) {
    if (response[0]!==START || response[8]!==END || response[4] || response[5] ||
        crc16Xmodem(response.subarray(1,6))!==((response[6]<<8)|response[7])) break;
    response = await readExactly(9);
  }
  if (response[0] !== START || response[8] !== END) throw new Error('Radio returned a malformed response frame.');
  const length = (response[4] << 8) | response[5];
  if (length !== 0 || response[1] !== commandId || response[2] !== 0 || response[3] !== ACK_SEQUENCE) throw new Error(`Radio rejected command 0x${commandId.toString(16).padStart(2, '0')}.`);
  const expectedCrc = crc16Xmodem(response.subarray(1, 6));
  const actualCrc = (response[6] << 8) | response[7];
  if (expectedCrc !== actualCrc) throw new Error('Radio response failed its CRC check.');
}

async function sendCommand(commandId, sequence, payload) {
  const writer = port.writable.getWriter();
  try { await writer.write(makeFrame(commandId, sequence, payload)); } finally { writer.releaseLock(); }
  await expectAck(commandId);
}

function showProgress(value) {
  elements.progress.value = value;
  document.getElementById('percent').textContent = value + '%';
  document.getElementById('lcd').textContent = value + '%';
  document.getElementById('lcd-fill').setAttribute('width', String(value));
}

function syncPanel() {
  document.body.toggleAttribute('data-ready', Boolean(firmware) && !loading);
  document.body.toggleAttribute('data-connected', Boolean(port));
  const dialog = document.getElementById('confirm');
  if ((!port || !firmware) && dialog.open) dialog.close('cancel');
}

function confirmFlash() {
  const dialog = document.getElementById('confirm');
  document.getElementById('confirm-image').textContent = elements['file-details'].textContent;
  dialog.returnValue = 'cancel';
  return new Promise(resolve => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'yes'), { once: true });
    dialog.showModal();
  });
}

window.addEventListener('beforeunload', event => {
  if (busy) {
    event.preventDefault();
    event.returnValue = true;
  }
});


// Page translations and the firmware language can be chosen independently.
const requested = new URLSearchParams(location.search).get('fw');
let radioLang = requested === 'es' || requested === 'en' ? requested : (isES() ? 'es' : 'en');

function syncRadioLanguage() {
  radioLanguage.value = radioLang;
  const source = sourceURL(radioLang);
  sourceLink.href = source.href;
  sourceLink.download = source.pathname.split('/').pop();
  const url = new URL(location.href);
  url.searchParams.set('fw', radioLang);
  history.replaceState(null, '', url);
}

function rosaLabel(kind) {
  return 'Rosa 1.50e UDN8 · ' + (voice ? (isES() ? 'Voz TETRA · ' : 'TETRA voice · ') : '') + strings[kind === 'ssb' ? 13 : 12] + ' · ' + (radioLang === 'en' ? 'English' : 'Español');
}

function showSelection(label) {
  if (imageKind === 'web' || imageKind === 'ssb' || pin !== null) label = '✓ SHA-256 · ' + label;
  const size = firmware.length.toLocaleString();
  const count = Math.ceil(firmware.length / BLOCK_SIZE);
  elements['file-details'].textContent = label + ' · ' + size + ' bytes · ' + count + (isES() ? ' bloques' : ' blocks');
  elements['progress-label'].textContent = isES()
    ? (port ? 'Listo para instalar.' : 'Conecta la radio para instalar.')
    : (port ? 'Ready to flash.' : 'Ready to flash after connecting the radio.');
}

function useRosa(file) {
  if (!webReleaseReady || busy || loading || pin !== null) return;
  elements['firmware-file'].value = '';
  const kind = file ? 'ssb' : 'web';
  const lang = radioLang;
  const tables = voice;
  clearRetryPatch();
  return selectFirmware(rosaLabel(kind), async () => {
    const image = file ? await withOwnerSSB(file, lang) : await webImage(lang);
    if (!tables) return image;
    try {
      return await withVoice(image, tables, lang, Boolean(file));
    } catch (error) {
      // A rejected ZIP disarms the image. Retain only the verified SSB
      // patch for the next file choice, so retrying cannot drop SSB.
      if (file) retryPatch = copyPatch(image, lang);
      throw error;
    } finally {
      image.fill(0);
    }
  }, kind);
}

function updateControls() {
  syncPanel();
  document.body.dataset.image = imageKind;
  normalImage.disabled = busy || loading || imageKind === 'web';
  ownerFile.disabled = busy || loading;
  voiceFile.disabled = voiceRemove.disabled = busy || loading || !webReleaseReady || pin !== null;
  voiceRemove.hidden = !voice;
  voiceStatus.textContent = !voice ? '' : loading
    ? (isES() ? 'Comprobando las tablas…' : 'Checking tables…')
    : (imageKind === 'web' || imageKind === 'ssb')
      ? (isES() ? 'Voz TETRA verificada' : 'TETRA voice verified')
      : (isES() ? 'Revisa el error de instalación y vuelve a elegir el archivo.' : 'Check the error and choose the file again.');
  edition.textContent = strings[loading ? 10 : imageKind === 'web' ? 2 : imageKind === 'ssb' ? 3 : 11];
  radioLanguage.disabled = busy || loading || connecting || pin !== null;
  choice.input.disabled = busy || loading;
  elements['firmware-file'].disabled = busy || loading;
  elements['experimental-button'].disabled = busy || loading;
  elements['connect-button'].disabled = connecting || Boolean(port) || busy;
  elements['disconnect-button'].disabled = !port || busy;
  elements['flash-button'].disabled = !port || !firmware || busy || loading;
}

async function selectFirmware(label, read, kind = "other") {
  if (busy || loading) return;
  // Never leave a previous image armed after a failed file change.
  if (imageKind === 'ssb' || imageKind === 'web') firmware.fill(0);
  if (kind === 'other') {
    voice = null;
    clearRetryPatch();
  }
  imageKind = '';
  firmware = undefined;
  document.body.removeAttribute('data-finished');
  document.body.removeAttribute('data-problem');
  showProgress(0);
  elements['progress-label'].textContent = words[1];
  if (!read) {
    elements['file-details'].textContent = words[0];
    updateControls();
    return;
  }
  loading = true;
  elements['file-details'].textContent = (isES() ? 'Cargando ' : 'Loading ') + label + '…';
  updateControls();
  try {
    firmware = await verifiedImage(await read());
    imageKind = kind;
    showSelection(label);
  } catch (error) {
    firmware = undefined;
    imageKind = '';
    document.body.setAttribute('data-problem','');
    elements['file-details'].textContent = (isES() ? 'Archivo rechazado. ' : 'Firmware selection failed. ') + error.message;
    log(`Firmware selection failed: ${error.message}`);
  } finally {
    loading = false;
    updateControls();
  }
}

async function disconnect() {
  if (!port) return;
  try { await port.close(); } catch (error) { log(`Disconnect warning: ${error.message}`); }
  port = undefined; pendingBytes = new Uint8Array();
  if (firmware && !busy && !document.body.hasAttribute('data-finished'))
    elements['progress-label'].textContent = document.documentElement.lang === 'es' ? 'Conecta la radio para instalar.' : 'Connect the radio first.';
  elements['connection-status'].textContent = words[2];
  updateControls();
}

async function flash() {
  if (!firmware || !port || busy || loading) return;
  const blocks = Math.ceil(firmware.length / BLOCK_SIZE);
  if (firmware.length < IMAGE_HEADER_OFFSET + IMAGE_HEADER_SIZE || blocks > 0x10000) {
    throw new Error(`Expected a .btf image between ${IMAGE_HEADER_OFFSET + IMAGE_HEADER_SIZE} and ${BLOCK_SIZE * 0x10000} bytes.`);
  }
  document.body.removeAttribute('data-finished');
  showProgress(0);
  busy = true; updateControls(); pendingBytes = new Uint8Array();
  try {
    log(document.documentElement.lang === 'es' ? 'Iniciando actualización de RT-950.' : 'Starting RT-950 bootloader session.');
    await sendCommand(command.identify, 0, new TextEncoder().encode('BOOTLOADER_V3'));
    await sendCommand(command.imageHeader, 0, firmware.slice(IMAGE_HEADER_OFFSET, IMAGE_HEADER_OFFSET + IMAGE_HEADER_SIZE));
    await sendCommand(command.blockCount, 0, new Uint8Array([(blocks - 1) >> 8, (blocks - 1) & 0xff]));
    for (let index = 0; index < blocks; index += 1) {
      // The bootloader takes full blocks; use erased flash bytes beyond EOF.
      const block = new Uint8Array(BLOCK_SIZE).fill(0xff);
      block.set(firmware.subarray(index * BLOCK_SIZE, (index + 1) * BLOCK_SIZE));
      await sendCommand(command.block, index, block);
      const percent = Math.round(((index + 1) / blocks) * 100);
      showProgress(Math.min(99,percent));
      elements['progress-label'].textContent = isES() ? `Bloque ${index+1} de ${blocks}.` : `Writing block ${index + 1} of ${blocks}.`;
    }
    await sendCommand(command.finish, 0, new Uint8Array());
    showProgress(100);
    document.body.setAttribute('data-finished','');
    elements['progress-label'].textContent = isES() ? 'Instalación completa. La radio se está reiniciando.' : 'Flash complete. The radio is restarting into the new firmware.';
    log(document.documentElement.lang === 'es' ? 'La radio confirmó la instalación.' : 'Flash complete. Finish acknowledged.');
  } finally { busy = false; updateControls(); }
}

elements['firmware-file'].addEventListener('change', ({ target }) => {
  const [file] = target.files;
  return selectFirmware(file?.name, file ? () => file.arrayBuffer() : null);
});

elements['experimental-button'].addEventListener('click', () => {
  if (busy || loading) return;
  elements['firmware-file'].value = '';
  return selectFirmware(choice.file(), choice.load);
});

elements['connect-button'].addEventListener('click', async () => {
  if (connecting || port || busy) return;
  connecting = true;
  updateControls();
  try {
    if (!('serial' in navigator)) throw new Error(document.documentElement.lang === 'es' ? 'Usa Chrome o Edge con Web Serial por HTTPS o localhost.' : 'Use a Web Serial browser over HTTPS or localhost.');
    const selectedPort = await navigator.serial.requestPort();
    await selectedPort.open({ baudRate: BAUD_RATE, dataBits: 8, stopBits: 1, parity: 'none', flowControl: 'none' });
    port = selectedPort;
    pendingBytes = new Uint8Array();
    if (firmware) elements['progress-label'].textContent = document.documentElement.lang === 'es' ? 'Listo para instalar.' : 'Ready to install.';
    elements['connection-status'].textContent = isES() ? 'Conectada · 115200 baudios' : 'Connected · 115200 baud'; log(document.documentElement.lang === 'es' ? 'Puerto conectado.' : 'Serial device connected.'); updateControls();
  } catch (error) { port = undefined; elements['connection-status'].textContent = (isES() ? 'Error de conexión. ' : 'Connection failed. ') + error.message; log(`Connection failed: ${error.message}`); updateControls(); }
  finally {
    connecting = false;
    updateControls();
  }
});
elements['disconnect-button'].addEventListener('click', disconnect);
elements['flash-button'].addEventListener('click', async () => {
  if (!port || !firmware || busy || loading) return;
  const selected = firmware, connected = port;
  if (!(await confirmFlash()) || selected !== firmware || connected !== port) return;
  try { await flash(); } catch (error) { elements['progress-label'].textContent = (isES() ? 'Error al instalar. ' : 'Flash failed. ') + error.message; log(`Flash failed: ${error.message}`); } });
elements['clear-log-button'].addEventListener('click', () => { elements['activity-log'].textContent = words[3]; });
navigator.serial?.addEventListener('disconnect', (event) => { if (event.target === port) disconnect(); });
updateControls();

normalImage.addEventListener('click', () => useRosa());
function changeVoice(file) {
  if (voiceFile.disabled) return;
  const patch = currentPatch();
  voice = file;
  useRosa(patch);
}
voiceFile.addEventListener('change', () => {
  const [file] = voiceFile.files;
  voiceFile.value = '';
  if (file) changeVoice(file);
});
voiceRemove.addEventListener('click', () => changeVoice(null));
ownerFile.addEventListener('change', () => {
  const [file] = ownerFile.files;
  ownerFile.value = '';
  if (file) useRosa(file);
});
radioLanguage.addEventListener('change', () => {
  if (radioLanguage.disabled || radioLanguage.value === radioLang) {
    radioLanguage.value = radioLang;
    return;
  }
  const patch = currentPatch();
  radioLang = radioLanguage.value;
  syncRadioLanguage();
  useRosa(patch);
});
if (pin === null && webReleaseReady) {
  syncRadioLanguage();
  useRosa();
} else if (pin === null) {
  document.getElementById('other-images').open = true;
}
