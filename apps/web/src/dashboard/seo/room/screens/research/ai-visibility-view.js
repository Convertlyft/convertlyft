// AI visibility screen — what it says and what a press sends (touch-ups #18). Pure.
import { AI_LOCATIONS, aiLocation, aiPlatformsFor, defaultAiPlace } from '../../../../../../seo-ai-locations.mjs';
import { fmtDate } from '../../format';

export { AI_LOCATIONS, defaultAiPlace };
const LABEL = { google: 'Google AI Overview', chat_gpt: 'ChatGPT' };

/** What the screen sends to ai-brand-lookup. The server defaults the site and rivals. */
export const aiCheckBody = (place) => ({ location_code: place.location, language_code: place.language });

/** Check now: the latest lookup, for the picked country. `press` is the shared paid press. */
export const runAiCheck = (press, ws, place) => press('ai-brand-lookup', ws, aiCheckBody(place));

/** Which assistants this country and language can be checked in, in words. */
export function coverage(place) {
  const loc = aiLocation(place.location);
  const platforms = aiPlatformsFor(place.location, place.language);
  const country = loc?.name ?? 'that country';
  if (platforms.length === 0) return { platforms, country, can: `AI answers are not held for ${country} in that language, so nothing can be checked there.`, note: null };
  const names = platforms.map((p) => LABEL[p]).join(' and ');
  const note = platforms.includes('chat_gpt') ? null : 'ChatGPT answers are held only for the United States in English, so it is not checked here.';
  return { platforms, country, can: `In ${country} we can check ${names}.`, note };
}

/** The how-it-works paragraph. Checks are included in the plan, so no price is said (CVL-448: never credits). */
export function howItWorks(place) {
  const c = coverage(place);
  const names = c.platforms.map((p) => LABEL[p]).join(' and ');
  return {
    ...c,
    text: c.platforms.length === 0 ? c.can
      : `We look up which AI answers name your site, from the answers our data source holds for ${names}. ${c.can} Each check runs only when you press Check now. To ask your own question live, use the Prompts tab.`,
  };
}

/** The Share tile’s caption: a check that ran and found nothing says so, with its date. */
export function shareCaption(pull, answers, share) {
  if (!pull) return 'Not checked yet';
  if (answers === 0) return `No answers named you on ${fmtDate(pull.takenOn)}.`;
  return share == null ? 'No answers read' : 'answers that name you';
}
