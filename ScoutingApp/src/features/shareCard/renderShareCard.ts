// A finished match drawn as a picture to share (1080×1350, the portrait size social apps show
// whole). Drawn straight on a canvas, so no screenshot library and nothing from the page leaks in.
// Always the dark brand look, whatever theme the app is in.

export type ShareCardMatch = {
  eventName: string;
  matchLabel: string;
  redScore: number;
  blueScore: number;
  red: number[];
  blue: number[];
  winner: 'red' | 'blue' | 'tie' | null;
  siteLabel: string;
};

const W = 1080;
const H = 1350;
export const PAD = 88;
export const TEXT_WIDTH = W - PAD * 2;
export const PLAIN_WASH = 'rgba(255,255,255,0.06)';
const FONT = '"IBM Plex Sans", system-ui, -apple-system, "Segoe UI", sans-serif';
export const COLORS = {
  bg: '#151413',
  surface: '#252422',
  border: '#33322e',
  text: '#ececeb',
  muted: '#afaeaa',
  dim: '#5e5b55',
  accent: '#3cbb7e',
  red: '#fb9090',
  redFill: 'rgba(207, 92, 104, 0.30)',
  blue: '#60a5fa',
  blueFill: 'rgba(92, 141, 207, 0.30)',
};

type Ctx = CanvasRenderingContext2D;

// Sets the largest font up to `size` that keeps the text within maxWidth, and says which it was.
function fitSize(ctx: Ctx, text: string, weight: number, size: number, maxWidth = Infinity): number {
  ctx.font = `${weight} ${size}px ${FONT}`;
  while (size > 20 && ctx.measureText(text).width > maxWidth) {
    size -= 2;
    ctx.font = `${weight} ${size}px ${FONT}`;
  }
  return size;
}

// One line of text, made smaller until it fits.
export function drawText(ctx: Ctx, text: string, x: number, y: number, style: { color: string; weight: number; size: number; maxWidth?: number }): void {
  fitSize(ctx, text, style.weight, style.size, style.maxWidth);
  ctx.fillStyle = style.color;
  ctx.fillText(text, x, y);
}

export function drawBox(ctx: Ctx, x: number, y: number, width: number, height: number): void {
  ctx.fillStyle = COLORS.surface;
  ctx.strokeStyle = COLORS.border;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(x, y, width, height, 28);
  ctx.fill();
  ctx.stroke();
}

// The dark card every shared picture starts from, with one colour washing in from the top left.
export async function startCard(washColor: string): Promise<{ canvas: HTMLCanvasElement; ctx: Ctx }> {
  await loadCardFonts();
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('This browser cannot draw pictures.');
  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, W, H);
  const wash = ctx.createLinearGradient(0, 0, W * 0.9, H * 0.6);
  wash.addColorStop(0, washColor);
  wash.addColorStop(1, 'rgba(21, 20, 19, 0)');
  ctx.fillStyle = wash;
  ctx.fillRect(0, 0, W, H);
  ctx.textBaseline = 'alphabetic';
  return { canvas, ctx };
}

export function winnerLine(match: Pick<ShareCardMatch, 'winner'>): string {
  if (match.winner === 'red') return 'Red alliance wins';
  if (match.winner === 'blue') return 'Blue alliance wins';
  if (match.winner === 'tie') return 'Tied';
  return 'Final';
}

export async function renderShareCard(match: ShareCardMatch): Promise<Blob> {
  const { canvas, ctx } = await startCard(match.winner === 'blue' ? COLORS.blueFill : match.winner === 'red' ? COLORS.redFill : PLAIN_WASH);
  drawText(ctx, match.eventName.toUpperCase(), PAD, 170, { color: COLORS.muted, weight: 600, size: 40, maxWidth: TEXT_WIDTH });
  drawText(ctx, match.matchLabel, PAD, 250, { color: COLORS.text, weight: 700, size: 64 });

  // The score, winner in its alliance colour, loser dimmed.
  const redColor = match.winner === 'blue' ? COLORS.muted : COLORS.red;
  const blueColor = match.winner === 'red' ? COLORS.muted : COLORS.blue;
  const red = String(match.redScore);
  const blue = String(match.blueScore);
  const dash = ' – ';
  const scoreSize = fitSize(ctx, `${red}${dash}${blue}`, 700, 230, TEXT_WIDTH);
  let scoreX = PAD;
  for (const [text, color] of [[red, redColor], [dash, COLORS.dim], [blue, blueColor]]) {
    drawText(ctx, text, scoreX, 600, { color, weight: 700, size: scoreSize });
    scoreX += ctx.measureText(text).width;
  }

  drawText(ctx, winnerLine(match), PAD, 700, { color: COLORS.text, weight: 600, size: 54 });

  // The two alliances.
  const boxY = 790;
  const boxH = 300;
  const gap = 32;
  const boxW = (TEXT_WIDTH - gap) / 2;
  const drawAlliance = (x: number, label: string, teams: number[], color: string) => {
    drawBox(ctx, x, boxY, boxW, boxH);
    drawText(ctx, label, x + 36, boxY + 70, { color, weight: 600, size: 34 });
    teams.slice(0, 4).forEach((team, index) => {
      drawText(ctx, String(team), x + 36, boxY + 140 + index * 62, { color, weight: 700, size: 52 });
    });
  };
  drawAlliance(PAD, 'RED', match.red, COLORS.red);
  drawAlliance(PAD + boxW + gap, 'BLUE', match.blue, COLORS.blue);

  return finishCard(canvas, ctx, match.siteLabel);
}

// Footer: the wordmark and where to find it. Every shared picture ends the same way.
export function finishCard(canvas: HTMLCanvasElement, ctx: Ctx, siteLabel: string): Promise<Blob> {
  ctx.strokeStyle = COLORS.border;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(PAD, 1180);
  ctx.lineTo(W - PAD, 1180);
  ctx.stroke();
  drawText(ctx, 'FRC', PAD, 1262, { color: COLORS.text, weight: 700, size: 46 });
  drawText(ctx, 'MOB', PAD + ctx.measureText('FRC').width, 1262, { color: COLORS.accent, weight: 700, size: 46 });
  ctx.textAlign = 'right';
  drawText(ctx, siteLabel, W - PAD, 1258, { color: COLORS.muted, weight: 500, size: 30 });
  ctx.textAlign = 'left';
  return canvasPng(canvas);
}

async function loadCardFonts(): Promise<void> {
  // The page's font may not be loaded at these weights yet; a fallback font would still draw.
  try {
    await Promise.all([document.fonts.load(`700 120px ${FONT}`), document.fonts.load(`500 40px ${FONT}`)]);
  } catch {
    // Fall back to the system font.
  }
}

function canvasPng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Could not make the picture.'))), 'image/png');
  });
}
