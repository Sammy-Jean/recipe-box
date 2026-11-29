// Turns pasted text (an Instagram or TikTok caption, a recipe someone texted or emailed)
// into a recipe: title, ingredients, steps, notes, servings and time. It's a best guess;
// the person checks it over in the editor before saving.

const EMOJI = /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}\uFE0F\u200D\u20E3]/gu;
const BULLET = /^[\s•·\-–—*▪▫◾◽●○◦‣⁃✔✓☑✅➡→>»|]+/;
const STEP_NUMBER = /^(?:step\s*)?\d{1,2}\s*[.):\-–]\s+|^step\s*\d{1,2}\s*[:.]?\s*/i;
const QTY_START = /^(?:\d|[½¼¾⅓⅔⅛]|(?:a|an|one|two|three|four|five|six|half|a few|few|pinch|dash|handful|splash|squeeze|juice of|zest of|some)\b)/i;
const UNIT_WORDS = /\b(cups?|tbsp|tablespoons?|tsp|teaspoons?|oz|ounces?|lbs?|pounds?|grams?|g|kg|ml|cans?|cloves?|pinch|dash|sticks?|slices?|bunch|handful|packages?|jars?|large|medium|small)\b/i;
const COOK_VERB = /^(preheat|heat|warm|mix|add|stir|bake|cook|combine|whisk|place|pour|serve|season|let|chop|dice|mince|slice|cut|blend|transfer|remove|fold|roll|bring|simmer|boil|fry|saute|sauté|grill|roast|top|spread|sprinkle|drizzle|cover|refrigerate|chill|freeze|toss|marinate|line|grease|melt|beat|knead|shape|form|press|flip|garnish|enjoy|in a|in the|once|while|meanwhile|then|next|finally|after|when|using|set|put|arrange|scoop|spoon|divide|wrap|soak|rinse|drain|pat|peel|grate|squeeze|repeat|allow|return|reduce|turn|keep|store|make|prepare|start|begin)(?=[\s,.:;!]|$)/i;
const PROMO = /\b(link in (my )?bio|follow (me|us|@|for)|save (this|it|for later)|comment\b.*\b(below|recipe|word)|tag (a|someone|your)|full recipe (is )?(on|at|in)|subscribe|like and share|dm me|use code|#ad\b|sponsored)\b/i;

const HEADERS = [
  ['ingredients', /^(ingredients?|ingredient list|what you('ll)? need|you('ll)? need|shopping list|for the recipe)\b\s*:?/i],
  ['steps', /^(instructions?|directions?|method|steps?|how to( make( it| them| this)?)?|preparation|to make( it)?|recipe steps)\b\s*:?/i],
  ['notes', /^(notes?|tips?|recipe notes?|chef'?s notes?|storage|to store|substitutions?)\b\s*:?/i],
];

function tidy(line) {
  return line
    .replace(/(\d)\uFE0F?\u20E3/g, '$1. ') // 1️⃣ -> "1. "
    .replace(EMOJI, ' ')
    .replace(/(^|\s)#[\p{L}\p{N}_]+/gu, ' ') // hashtags
    .replace(/(^|\s)@[\w.]+/g, ' ') // @mentions
    .replace(/\s+/g, ' ')
    .trim();
}

function header(line) {
  const plain = line.replace(BULLET, '').trim();
  for (const [kind, re] of HEADERS) {
    const m = plain.match(re);
    if (!m) continue;
    const rest = plain.slice(m[0].length).replace(/^[\s:\-–—]+/, '');
    // A real header is short ("Ingredients:"), or a header followed by the content on the same line.
    if (!rest || /:\s*$/.test(m[0]) || plain.length < 30) return { kind, rest };
  }
  return null;
}

const looksLikeIngredient = (s) => s.length <= 90 && !/[.!?]$/.test(s) && (QTY_START.test(s) || UNIT_WORDS.test(s.split(' ').slice(0, 3).join(' ')));
const looksLikeStep = (s) => STEP_NUMBER.test(s) || COOK_VERB.test(s) || (s.length > 70 && /[a-z]/.test(s));

// "2 bananas, 1 cup oat flour, 2 eggs" on one line -> three ingredients.
function splitInlineList(s) {
  const parts = s.split(/\s*[,;]\s*(?![^()]*\))/).map((x) => x.trim()).filter(Boolean);
  if (parts.length >= 3 && parts.filter((p) => QTY_START.test(p)).length >= Math.ceil(parts.length / 2)) return parts;
  return [s];
}

// "1. Preheat the oven. 2. Mix everything." on one line -> separate steps.
function splitInlineSteps(s) {
  if ((s.match(/(?:^|\s)\d{1,2}[.)]\s+[A-Z]/g) || []).length >= 2) return s.split(/\s+(?=\d{1,2}[.)]\s+[A-Z])/);
  return [s];
}

// A long paragraph of method -> one step per sentence.
function splitSentences(s) {
  const parts = s.replace(/([.!])\s+(?=[A-Z])/g, '$1\n').split('\n').map((x) => x.trim()).filter(Boolean);
  return parts.length >= 3 || s.length > 160 ? parts : [s];
}

function readServings(text) {
  const m = text.match(/\b(?:serves|servings?|makes|yields?|portions?)\s*[:\-–]?\s*(\d{1,3})\b/i) || text.match(/\b(\d{1,3})\s*(?:servings|portions|people)\b/i);
  return m ? Number(m[1]) : null;
}

function readMinutes(text) {
  const toMin = (n, unit) => (/^h/i.test(unit) ? Number(n) * 60 : Number(n));
  const total = text.match(/\b(?:total(?: time)?|ready in|takes)\s*[:\-–]?\s*(\d+)\s*(min(?:ute)?s?|h(?:ou)?rs?|hours?)\b/i);
  if (total) return toMin(total[1], total[2]);
  let sum = 0;
  for (const label of ['prep', 'cook', 'bake']) {
    const m = text.match(new RegExp(`\\b${label}(?: time)?\\s*[:\\-–]?\\s*(\\d+)\\s*(min(?:ute)?s?|h(?:ou)?rs?|hours?)\\b`, 'i'));
    if (m) sum += toMin(m[1], m[2]);
  }
  return sum || null;
}

const INFO_LINE = /^(?:serves|servings?|makes|yields?|portions?|prep(?: time)?|cook(?: time)?|bake(?: time)?|total(?: time)?|ready in)\b[^a-z]*(?:\d|$)/i;

export function parseRecipeText(raw) {
  const text = String(raw || '').replace(/\r/g, '').replace(/[\u200B\u2060]/g, '');
  const servings = readServings(text);
  const totalMinutes = readMinutes(text);
  // Drop "save this!", "link in bio" and the like, one sentence at a time.
  const dropPromo = (l) => l.replace(/([.!?])\s+/g, '$1\n').split('\n').filter((x) => !PROMO.test(x)).join(' ').trim();
  const lines = text.split('\n').map(tidy).map(dropPromo).filter((l) => l && !/^[\W_]+$/.test(l));

  let title = '';
  const intro = [];
  const buckets = { ingredients: [], steps: [], notes: [] };
  let section = null;
  let sawHeader = false;

  for (const line of lines) {
    const h = header(line);
    if (h) {
      section = h.kind;
      sawHeader = true;
      if (h.rest) buckets[section].push(h.rest);
      continue;
    }
    if (INFO_LINE.test(line) && line.length < 60) continue; // "Serves 4", "Prep: 10 min"
    if (!section) {
      if (!title && !looksLikeIngredient(line) && !STEP_NUMBER.test(line)) { title = line; continue; }
      intro.push(line);
      continue;
    }
    buckets[section].push(line);
  }

  // No headers at all: sort the lines by what they look like.
  if (!sawHeader) {
    const rest = intro.splice(0);
    let reachedSteps = false;
    for (const line of rest) {
      const clean = line.replace(BULLET, '').trim();
      if (!reachedSteps && looksLikeIngredient(clean) && !STEP_NUMBER.test(clean)) buckets.ingredients.push(line);
      else if (looksLikeStep(clean) || reachedSteps) { buckets.steps.push(line); reachedSteps = true; }
      else if (!buckets.ingredients.length) intro.push(line);
      else buckets.notes.push(line);
    }
  }

  const ingredients = buckets.ingredients
    .flatMap((l) => splitInlineList(l.replace(BULLET, '').trim()))
    .map((l) => l.replace(/^[-–]\s*/, '').trim())
    .filter(Boolean);
  const steps = buckets.steps
    .flatMap((l) => splitInlineSteps(l.replace(BULLET, '').trim()))
    .map((l) => l.replace(STEP_NUMBER, '').trim())
    .flatMap(splitSentences)
    .filter(Boolean);

  title = title.replace(BULLET, '').replace(/[\s:\-–—!]+$/, '').trim();
  if (title.length > 90) title = title.slice(0, 90).replace(/\s+\S*$/, '') + '…';
  if (/^(recipe|ingredients?)$/i.test(title)) title = '';

  return {
    title,
    ingredients,
    steps,
    notes: [...intro, ...buckets.notes].join('\n').trim(),
    servings,
    totalMinutes,
  };
}

// Links in a caption or message that could be the full recipe on a website. Social sites,
// link-in-bio pages and shops are left out, since they never hold the recipe itself.
const NOT_RECIPE_SITES = /(^|\.)(tiktok\.com|instagram\.com|facebook\.com|fb\.watch|fb\.com|threads\.net|youtube\.com|youtu\.be|pinterest\.com|pin\.it|x\.com|twitter\.com|snapchat\.com|linktr\.ee|beacons\.ai|stan\.store|campsite\.bio|amazon\.com|amzn\.to|liketk\.it|ltk\.app|shopmy\.us|spotify\.com|apple\.com)$/i;
export function recipeLinksIn(text) {
  const found = [];
  const s = String(text || '');
  const add = (raw) => {
    let u = raw.replace(/[.,;:!?)\]}'"]+$/, '');
    if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
    try {
      const p = new URL(u);
      if (!NOT_RECIPE_SITES.test(p.hostname.replace(/^www\./i, ''))) found.push(p.toString());
    } catch { /* not a link */ }
  };
  for (const m of s.matchAll(/\b(?:https?:\/\/|www\.)[^\s<>"'()]+/gi)) add(m[0]);
  // "Full recipe: mysite.com/tacos" written without http or www (a path is needed, so a
  // plain "Amazon.com" mention doesn't count).
  for (const m of s.matchAll(/(?:^|[\s(])((?:[a-z0-9-]+\.)+(?:com|net|org|co|blog|kitchen|recipes|food|us|ca|uk)\/[^\s<>"'()]+)/gi)) add(m[1]);
  return [...new Set(found)].slice(0, 3);
}
