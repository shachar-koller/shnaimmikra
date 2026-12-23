export const COMMENTARIES = ['onkelos', 'rashi'];
export const READINGS = ['mikra1', 'mikra2', ...COMMENTARIES];
export const ALIYAH_COUNT = 7;
export const ALIYAH_NAMES = ['Rishon', 'Sheni', 'Shlishi', "Rivi'i", 'Chamishi', 'Shishi', "Shevi'i"];
export const aliyahField = (reading, index) => `${reading}_${index + 1}`;
export const ALIYAH_FIELDS = READINGS.flatMap(reading =>
  Array.from({ length: ALIYAH_COUNT }, (_, index) => aliyahField(reading, index)));
export const readingChecks = (progress, reading) => Array.from({ length: ALIYAH_COUNT }, (_, index) =>
  progress?.[aliyahField(reading, index)] === true);
const READING_FIELDS = Object.fromEntries(READINGS.map(reading => [reading,
  Array.from({ length: ALIYAH_COUNT }, (_, index) => aliyahField(reading, index))]));
export const readingCount = (progress, reading) => {
  let count = 0;
  if (progress) for (const field of READING_FIELDS[reading]) if (progress[field] === true) count += 1;
  return count;
};
export const readingComplete = (progress, reading) => readingCount(progress, reading) === ALIYAH_COUNT;
export const aliyahSteps = progress => readingCount(progress, 'mikra1') + readingCount(progress, 'mikra2')
  + Math.max(readingCount(progress, 'onkelos'), readingCount(progress, 'rashi'));
// A parsha uses one or the other. Its checks decide, and only an empty or tied
// parsha follows the fallback, so the choice syncs along with the checks.
export function chosenCommentary(progress, fallback = 'onkelos') {
  const onkelos = readingCount(progress, 'onkelos'), rashi = readingCount(progress, 'rashi');
  return rashi > onkelos ? 'rashi' : onkelos > rashi ? 'onkelos' : fallback;
}
export const otherCommentary = commentary => commentary === 'rashi' ? 'onkelos' : 'rashi';
// Swapping rather than moving keeps a hidden set from an old or conflicting edit,
// and switching back restores exactly what was there.
export function commentarySwapPatch(progress, from, to) {
  const source = readingChecks(progress, from), target = readingChecks(progress, to);
  return Object.fromEntries(source.flatMap((checked, index) => checked === target[index] ? [] : [
    [aliyahField(to, index), checked], [aliyahField(from, index), target[index]],
  ]));
}
export const hasReadingProgress = progress => READINGS.some(reading => readingCount(progress, reading) > 0);

// Every save runs this over the whole history, so it stays a plain loop.
export const normalizeProgress = (progress = {}) => {
  const checked = {};
  for (const field of ALIYAH_FIELDS) if (progress[field] === true) checked[field] = true;
  return checked;
};
export const readingPatch = patch => Object.fromEntries(
  ALIYAH_FIELDS.filter(field => typeof patch[field] === 'boolean').map(field => [field, patch[field]]));
export const wholeReadingPatch = (reading, checked) => Object.fromEntries(
  Array.from({ length: ALIYAH_COUNT }, (_, index) => [aliyahField(reading, index), checked]));
export const applyReadingPatch = (progress, patch) => normalizeProgress({ ...progress, ...readingPatch(patch) });
