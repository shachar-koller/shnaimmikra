export const COMMENTARIES = ['onkelos', 'rashi'];
// What a parsha is learned with. Both means reading both; either one still finishes the parsha.
export const COMMENTARY_CHOICES = [...COMMENTARIES, 'both'];
export const commentariesIn = choice => choice === 'both' ? COMMENTARIES : [choice];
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
export const aliyahSteps = (progress, commentary) =>
  ['mikra1', 'mikra2', commentary].reduce((sum, reading) => sum + readingCount(progress, reading), 0);
/** Someone's own pick for a parsha wins. Without one its checks decide, then the default. */
export function commentaryChoice(progress, picked, fallback = 'onkelos') {
  if (COMMENTARY_CHOICES.includes(picked)) return picked;
  const onkelos = readingCount(progress, 'onkelos'), rashi = readingCount(progress, 'rashi');
  return rashi > onkelos ? 'rashi' : onkelos > rashi ? 'onkelos' : fallback;
}
/**
 * The one commentary that counts toward finishing a parsha: all seven aliyos must be in the same one.
 * A finished one always counts, so changing the choice later never reopens a parsha.
 */
export function countedCommentary(progress, choice = 'onkelos') {
  const finished = COMMENTARIES.filter(commentary => readingComplete(progress, commentary));
  if (finished.length === 1) return finished[0];
  if (choice !== 'both') return choice;
  return readingCount(progress, 'rashi') > readingCount(progress, 'onkelos') ? 'rashi' : 'onkelos';
}
/** The commentaries a parsha's checklist lists: the chosen ones, and the one that finished it. */
export const listedCommentaries = (progress, choice) => COMMENTARIES.filter(commentary =>
  commentariesIn(choice).includes(commentary) || commentary === countedCommentary(progress, choice));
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
