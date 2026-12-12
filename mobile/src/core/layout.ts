/** Dimensions are logical dp after subtracting cutouts and the system bars. */
export function geometry(width: number, height: number, fontScale = 1) {
  const rail = width >= 700 || (width >= 530 && height < 470);
  const side = rail ? (width >= 1120 ? 222 : 76) : 0;
  const page = Math.min(width - side, 1232);
  const pad = page >= 800 ? 32 : page > 500 ? 24 : page < 340 ? 12 : 18;
  const content = page - pad * 2;
  const columns = content >= 882 ? 6 : content >= 655 ? 4 : content >= 450 ? 3 : 2;
  const card = Math.floor((content - (columns - 1) * 14) / (columns + (page < 620 ? .32 : 0)));
  const narrow = page < 360;
  const short = height < 470;
  const splitPlayer = width >= 720 || (width > height && width >= 520);
  const playerWidth = Math.min(width, splitPlayer ? 980 : 520);
  const artwork = splitPlayer
    ? Math.min(460, Math.max(150, height - 190), Math.floor(playerWidth * .46))
    : Math.min(432, playerWidth - (narrow ? 44 : 64), Math.max(160, height * .46));
  return {
    rail, side, page, pad, content, narrow, short, columns, card, splitPlayer, playerWidth, artwork,
    labels: side > 100 || (!rail && !short && width / Math.max(fontScale, 1) >= 330),
    heroHeight: Math.round(Math.min(340, Math.max(short ? 165 : 200, content * .61, height * .245))),
    width, height,
  };
}
