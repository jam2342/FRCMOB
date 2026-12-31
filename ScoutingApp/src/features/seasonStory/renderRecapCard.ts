import type { SeasonStoryEvent } from '../../api';
import { COLORS, drawBox, drawText, finishCard, PAD, PLAIN_WASH, startCard, TEXT_WIDTH } from '../shareCard/renderShareCard';
import { bestMatchText, finishText, rankFigure, recordText } from './story';

export type RecapCard = {
  teamNumber: number;
  nickname: string | null;
  event: SeasonStoryEvent;
  siteLabel: string;
};

// One team's event, drawn to share: the finish, the record, and the numbers behind it. Same
// size and dark brand look as the match picture (renderShareCard.ts).
export async function renderRecapCard(card: RecapCard): Promise<Blob> {
  const { event } = card;
  const won = event.finish === 'won';
  const { canvas, ctx } = await startCard(won ? 'rgba(60, 187, 126, 0.28)' : PLAIN_WASH);
  const line = (text: string, y: number, color: string, weight: number, size: number) =>
    drawText(ctx, text, PAD, y, { color, weight, size, maxWidth: TEXT_WIDTH });

  line(event.event_name.toUpperCase(), 170, COLORS.muted, 600, 40);
  line(`Team ${card.teamNumber}`, 280, COLORS.text, 700, 96);
  if (card.nickname) line(card.nickname, 345, COLORS.muted, 500, 44);
  line(finishText(event), 500, won ? COLORS.accent : COLORS.text, 700, 92);
  line(recordText(event.record), 740, COLORS.text, 700, 230);
  line('wins – losses' + (event.record.ties ? ' – ties' : ''), 800, COLORS.muted, 500, 40);

  // Up to three figures in a row of boxes.
  const figures = [
    ['QUAL RANK', rankFigure(event)],
    ['RATING', event.rating_0_100 != null ? event.rating_0_100.toFixed(1) : null],
    ['BEST MATCH', bestMatchText(event.best_match)],
  ].filter((row): row is [string, string] => Boolean(row[1]));
  const boxY = 880;
  const boxH = 220;
  const gap = 28;
  const boxW = figures.length ? (TEXT_WIDTH - gap * (figures.length - 1)) / figures.length : 0;
  figures.forEach(([label, value], i) => {
    const x = PAD + i * (boxW + gap);
    drawBox(ctx, x, boxY, boxW, boxH);
    drawText(ctx, label, x + 32, boxY + 62, { color: COLORS.muted, weight: 600, size: 28 });
    drawText(ctx, value, x + 32, boxY + 150, { color: COLORS.text, weight: 700, size: 60, maxWidth: boxW - 64 });
  });

  return finishCard(canvas, ctx, card.siteLabel);
}
