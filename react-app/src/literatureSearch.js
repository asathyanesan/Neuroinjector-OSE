const PAPER_POOL_SIZE = 60;
const MIN_ROW_SCORE = 30;

// ─────────────────────────────────────────────────────────────────────────────
// BROAD-REGION CLARIFICATION
//
// "coordinates for cerebellum" names a PARENT structure, not a target. Silently
// returning whichever cerebellar rows happen to rank highest is misleading — the
// answer differs wildly depending on whether SIM, Crus I, or the fastigial
// nucleus surfaces first. When a query names ONLY a broad structure, ask which
// substructure is meant, and list the ones actually present in the corpus.
//
// `child` matches labels belonging to that parent. `selfOnly` matches labels
// that are just the parent restated ("cerebellum", "cerebellar cortex") — those
// are offered as an explicit "whole structure" option rather than a target.
// ─────────────────────────────────────────────────────────────────────────────
const BROAD_REGIONS = {
  cerebellum: {
    label: 'cerebellum',
    test: /\bcerebell(um|ar|a)\b/i,
    child: /cerebell|purkinje|vermis|crus|simplex|simple lobule|lobule|paraflocc|flocc|uvula|nodulus|culmen|declive|folium|tuber|pyramis|fastigial|interpos|dentate nucle|ansiform|paramedian|copula/i,
    selfOnly: /^(cerebellum|cerebellar cortex|cerebellar|cerebellar nuclei|deep cerebellar nuclei)$/i,
  },
  cortex: {
    label: 'cerebral cortex',
    test: /\b(cerebral cortex|neocortex|isocortex|cortex)\b/i,
    child: /cortex|cortical|prelimbic|infralimbic|cingulate|orbitofrontal|insular|motor|somatosensory|visual|auditory|retrosplenial|entorhinal|piriform|barrel|prefrontal/i,
    selfOnly: /^(cortex|cerebral cortex|neocortex|isocortex|cortical)$/i,
  },
  thalamus: {
    label: 'thalamus',
    test: /\bthalam(us|ic)\b/i,
    child: /thalam|geniculate|habenul|reticular nucleus|parafascic|reuniens|pulvinar/i,
    selfOnly: /^(thalamus|thalamic|dorsal thalamus|thalamic nuclei)$/i,
  },
  hypothalamus: {
    label: 'hypothalamus',
    test: /\bhypothalam(us|ic)\b/i,
    child: /hypothalam|arcuate|suprachiasm|paraventricular hypo|mammillary|preoptic|lateral hypothalamic/i,
    selfOnly: /^(hypothalamus|hypothalamic)$/i,
  },
  hippocampus: {
    label: 'hippocampus',
    test: /\bhippocamp(us|al)\b|\bhippocampal formation\b/i,
    child: /hippocamp|\bca1\b|\bca2\b|\bca3\b|dentate gyrus|subiculum|entorhinal/i,
    selfOnly: /^(hippocampus|hippocampal|hippocampal formation)$/i,
  },
  striatum: {
    label: 'striatum',
    test: /\bstriat(um|al)\b|\bbasal ganglia\b/i,
    child: /striat|caudoputamen|accumbens|putamen|caudate|pallid|olfactory tubercle/i,
    selfOnly: /^(striatum|striatal|dorsal striatum|ventral striatum|basal ganglia)$/i,
  },
  amygdala: {
    label: 'amygdala',
    test: /\bamygdal(a|ar|oid)\b/i,
    child: /amygdal|basolateral|central nucle|medial nucle|intercalated|bed nucleus/i,
    selfOnly: /^(amygdala|amygdalar|amygdaloid|amygdaloid complex)$/i,
  },
  midbrain: {
    label: 'midbrain',
    test: /\bmidbrain\b|\bmesencephal/i,
    child: /midbrain|tegmental|substantia nigra|periaqueductal|collicul|red nucleus|interpeduncular|raphe/i,
    selfOnly: /^(midbrain|mesencephalon|ventral midbrain)$/i,
  },
  brainstem: {
    label: 'brainstem',
    test: /\bbrain\s*stem\b|\bhindbrain\b|\bmedulla\b(?!\s*oblongata\s+\w)|\bpons\b/i,
    child: /brainstem|medulla|pons|pontine|raphe|parabrachial|solitary|locus coeruleus|olivary|inferior olive|vestibular|trigeminal|ambiguus/i,
    selfOnly: /^(brainstem|brain stem|hindbrain|medulla|pons)$/i,
  },
};

// Phrases that mean "don't ask, just show me everything" — bypasses clarification.
const BROAD_OVERRIDE_RE =
  /\b(all|any|every|entire|whole|overview|survey|list all|show all|across)\b/i;

// ─────────────────────────────────────────────────────────────────────────────
// REGION MATCHING
//
// ccf_region is FREE TEXT: "VM thal", "Ventral lateral nucleus", "VM", "VL/VM",
// "ventromedial striatum", "ventral midbrain". Matching therefore runs on TOKEN
// SETS with canonical-acronym resolution on BOTH the label and the query.
//
// RULE 1 — label resolution requires token-set EQUALITY (after dropping generic
//   filler words), NOT subset. Subset matching wrongly mapped "ventral posterior
//   medial nucleus" (VPM) and "ventral medial geniculate nucleus" (MGv) onto VM,
//   because {ventral, medial, nucleus} is a subset of both and the discriminative
//   tokens (posterior, geniculate) were ignored. Query resolution stays subset,
//   since a query legitimately carries extra words.
//
// RULE 2 — HARD DISQUALIFIERS run BEFORE any scoring. Anatomy reuses adjectives
//   ("ventral", "medial") across unrelated structures, so alias resolution alone
//   leaks. If the query resolves to VM and the label contains "striat" or
//   "midbrain", the row is rejected outright — no score, no tiebreak.
//
// RULE 3 — if the QUERY resolves to a specific acronym, a label that does not
//   resolve to that acronym is a MISS. No loose token fallback. That fallback is
//   what let "cerebellum" and "cerebellar lobule VII" score on a query for
//   "cerebellar simplex lobule".
// ─────────────────────────────────────────────────────────────────────────────
const REGION_ALIASES = {
  // Cerebellum
  FN:    ['fn', 'fastigial nucleus', 'fastigial', 'medial cerebellar nucleus'],
  IP:    ['ip', 'interposed nucleus', 'interposed', 'interpositus', 'nucleus interpositus', 'anterior interposed'],
  DN:    ['dn', 'dentate nucleus', 'lateral cerebellar nucleus'],
  SIM:   ['sim', 'simplex lobule', 'simple lobule', 'lobulus simplex', 'lobule simplex', 'simplex'],
  CRUS1: ['crus 1', 'crus i'],
  CRUS2: ['crus 2', 'crus ii'],
  VERM:  ['vermis', 'cerebellar vermis'],
  IO:    ['io', 'inferior olive', 'inferior olivary', 'inferior olivary complex'],
  // Thalamus — VL and VM MUST stay distinct
  VAL:   ['val', 'vl', 'vlt', 'vl thal', 'vl thalamus', 'ventrolateral thalamus',
          'ventro lateral thalamus', 'ventral lateral thalamus', 'ventral lateral nucleus',
          'ventrolateral nucleus', 'ventrolateral thalamic nucleus', 'ventral lateral thalamic nucleus'],
  VM:    ['vm', 'vm thal', 'vm thalamus', 'ventromedial thalamus', 'ventro medial thalamus',
          'ventral medial thalamus', 'ventromedial thalamic nucleus', 'ventral medial thalamic nucleus',
          'ventromedial nucleus of the thalamus'],
  PF:    ['pf', 'parafascicular', 'parafascicular nucleus', 'pf thal'],
  CL:    ['central lateral nucleus', 'cl thal'],
  PO:    ['posterior complex', 'po thal', 'posterior thalamic nucleus'],
  PVT:   ['pvt', 'paraventricular thalamus', 'paraventricular nucleus of the thalamus'],
  MD:    ['md', 'mediodorsal thalamus', 'mediodorsal nucleus'],
  VPM:   ['vpm', 'ventral posteromedial nucleus', 'ventral posterior medial nucleus', 'vpm thal'],
  VPL:   ['vpl', 'ventral posterolateral nucleus', 'ventral posterior lateral nucleus'],
  LGN:   ['lgn', 'lateral geniculate', 'dorsal lateral geniculate'],
  MGN:   ['mgn', 'mgv', 'medial geniculate', 'medial geniculate nucleus',
          'ventral medial geniculate nucleus', 'medial geniculate nucleus ventral'],
  RT:    ['reticular nucleus of the thalamus', 'thalamic reticular nucleus'],
  // Hippocampus
  CA1:   ['ca1', 'field ca1', 'hippocampal ca1', 'dorsal hippocampus', 'ventral hippocampus'],
  CA2:   ['ca2', 'field ca2'],
  CA3:   ['ca3', 'field ca3'],
  DG:    ['dg', 'dentate gyrus'],
  ENT:   ['ent', 'entorhinal cortex', 'entorhinal'],
  SUB:   ['subiculum'],
  // Striatum / pallidum / basal forebrain
  ACB:   ['acb', 'nac', 'nucleus accumbens', 'accumbens', 'nac core', 'nac shell'],
  CP:    ['cp', 'caudoputamen', 'dorsal striatum', 'striatum'],
  VMSTR: ['ventromedial striatum', 'ventral medial striatum', 'vm striatum'],
  GPE:   ['gpe', 'globus pallidus external', 'external globus pallidus'],
  STN:   ['stn', 'subthalamic nucleus'],
  BST:   ['bnst', 'bed nucleus of the stria terminalis'],
  NBM:   ['nbm', 'nucleus basalis', 'nucleus basalis of meynert'],
  MS:    ['medial septum'],
  // Amygdala
  BLA:   ['bla', 'basolateral amygdala', 'basolateral amygdalar nucleus'],
  CEA:   ['cea', 'central amygdala', 'central amygdalar nucleus'],
  MEA:   ['mea', 'medial amygdala', 'medial amygdalar nucleus'],
  // Midbrain / brainstem
  VTA:   ['vta', 'ventral tegmental area'],
  VMB:   ['ventral midbrain'],
  SNC:   ['snc', 'substantia nigra pars compacta', 'substantia nigra compact part'],
  SNR:   ['snr', 'substantia nigra pars reticulata', 'substantia nigra reticular part'],
  PAG:   ['pag', 'periaqueductal gray', 'periaqueductal grey'],
  SC:    ['superior colliculus'],
  IC:    ['inferior colliculus', 'central nucleus of the inferior colliculus', 'cic'],
  LC:    ['lc', 'locus coeruleus'],
  DR:    ['dorsal raphe', 'dorsal raphe nucleus'],
  PB:    ['parabrachial nucleus'],
  NTS:   ['nts', 'nucleus of the solitary tract'],
  PN:    ['pontine nuclei'],
  RN:    ['red nucleus'],
  // Hypothalamus
  LHA:   ['lha', 'lateral hypothalamus', 'lateral hypothalamic area'],
  PVH:   ['pvn', 'paraventricular hypothalamic nucleus'],
  VMH:   ['vmh', 'ventromedial hypothalamus', 'ventromedial hypothalamic nucleus'],
  ARH:   ['arcuate nucleus'],
  SCH:   ['scn', 'suprachiasmatic nucleus'],
  LHB:   ['lhb', 'lateral habenula'],
  MHB:   ['mhb', 'medial habenula'],
  // Cortex / olfactory bulb
  PL:    ['prelimbic', 'prelimbic cortex'],
  ILA:   ['infralimbic', 'infralimbic cortex'],
  ACA:   ['acc', 'anterior cingulate', 'anterior cingulate cortex'],
  ORB:   ['ofc', 'orbitofrontal cortex'],
  AI:    ['insular cortex', 'insula', 'agranular insular'],
  MOP:   ['m1', 'primary motor cortex'],
  MOS:   ['m2', 'secondary motor cortex'],
  SSP:   ['s1', 'primary somatosensory', 'barrel cortex', 'barrel field'],
  VISP:  ['v1', 'primary visual cortex'],
  AUDP:  ['a1', 'primary auditory cortex'],
  RSP:   ['rsc', 'retrosplenial cortex'],
  PIR:   ['piriform cortex'],
  MOB:   ['olfactory bulb', 'main olfactory bulb'],
};

// ─────────────────────────────────────────────────────────────────────────────
// HARD DISQUALIFIERS — the layer that cannot leak.
// If the QUERY resolves to acronym A and the ROW LABEL matches A's disqualifier
// pattern, the row is rejected before any scoring path runs.
// ─────────────────────────────────────────────────────────────────────────────
const REGION_DISQUALIFIERS = {
  VM:    /striat|midbrain|geniculate|hypothalam|pallid|accumb|tegment|posterior\s+medial|colliculus/i,
  VAL:   /striat|midbrain|geniculate|hypothalam|pallid|accumb|tegment|posterior\s+lateral|colliculus/i,
  VPM:   /striat|midbrain|geniculate|hypothalam|cerebell/i,
  VPL:   /striat|midbrain|geniculate|hypothalam|cerebell/i,
  MGN:   /striat|midbrain|hypothalam|lateral geniculate|cerebell/i,
  LGN:   /striat|midbrain|hypothalam|medial geniculate|cerebell/i,
  VMH:   /thalam|striat|midbrain|geniculate|cerebell/i,
  VMSTR: /thalam|midbrain|geniculate|hypothalam|cerebell/i,
  VMB:   /thalam|striat|geniculate|hypothalam|cerebell/i,
  CP:    /accumb|pallid|thalam|midbrain|cerebell/i,
  ACB:   /caudoputamen|pallid|thalam|midbrain|cerebell/i,
  DG:    /cerebell|interpositus|dentate nucleus/i,
  DN:    /gyrus|hippocamp/i,
  IC:    /interposed|interpositus|cerebellar nucle/i,
  IP:    /collicul/i,
  SIM:   /herpes|hsv|virus|striat|thalam|hippocamp|cortex(?!.*cerebell)/i,
  CA1:   /cerebell|thalam|striat/i,
  CA3:   /cerebell|thalam|striat/i,
  FN:    /thalam|striat|hippocamp|hypothalam/i,
  IO:    /superior olive|thalam|striat/i,
};

function isDisqualified(label, acronym) {
  const re = REGION_DISQUALIFIERS[acronym];
  return !!re && re.test(label || '');
}

// Words naming a parent structure or pure filler. A label made ONLY of these
// identifies no specific target, so it must never qualify a row on its own.
const GENERIC_TOKENS = new Set([
  'nucleus', 'nuclei', 'area', 'region', 'part', 'of', 'the', 'complex', 'formation',
  'field', 'zone', 'body', 'layer', 'division', 'subdivision', 'group', 'segment',
  'cerebellum', 'cerebellar', 'cerebral', 'cortex', 'cortical', 'lobule', 'lobe',
  'thalamus', 'thalamic', 'hypothalamus', 'hypothalamic', 'hippocampus', 'hippocampal',
  'striatum', 'striatal', 'amygdala', 'amygdalar', 'midbrain', 'brainstem', 'brain',
  'anterior', 'posterior', 'dorsal', 'ventral', 'medial', 'lateral', 'rostral', 'caudal',
  'left', 'right', 'ipsilateral', 'contralateral', 'bilateral',
]);

const STOP_WORDS = new Set(['the', 'a', 'an', 'in', 'of', 'for', 'and', 'or', 'to', 'is', 'are',
  'was', 'were', 'with', 'that', 'this', 'it', 'be', 'as', 'at', 'by', 'from', 'on', 'not',
  'but', 'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would', 'could', 'should',
  'may', 'might', 'can', 'about', 'which', 'what', 'how', 'when', 'where', 'who', 'i', 'we',
  'my', 'our', 'you', 'your']);

function tokenize(text) {
  return (text || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/)
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
}

function tokenSet(text) {
  return new Set((text || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/).filter(Boolean));
}

function contentTokens(text) {
  return [...tokenSet(text)].filter((t) => !GENERIC_TOKENS.has(t));
}

// Label -> acronyms. STRICT: an alias matches only if its content-token set
// EQUALS the label's content-token set (or the label is the bare acronym).
function canonicalAcronymsForLabel(label) {
  const out = new Set();
  if (!label) return out;
  const lc = label.toLowerCase().trim();
  const labelContent = new Set(contentTokens(lc));
  Object.entries(REGION_ALIASES).forEach(([acr, aliases]) => {
    if (lc === acr.toLowerCase()) { out.add(acr); return; }
    for (const alias of aliases) {
      const aliasContent = new Set(contentTokens(alias));
      if (!aliasContent.size) continue;
      if (aliasContent.size !== labelContent.size) continue;
      let equal = true;
      aliasContent.forEach((t) => { if (!labelContent.has(t)) equal = false; });
      if (equal) { out.add(acr); return; }
    }
  });
  return out;
}

// Query -> acronyms. SUBSET is correct here: a query legitimately carries extra
// words ("coordinates for VM thal in mice"), so an alias contained within the
// query's tokens counts as a hit.
function canonicalAcronyms(query) {
  const out = new Set();
  if (!query) return out;
  const lc = query.toLowerCase();
  const qTokens = tokenSet(lc);
  Object.entries(REGION_ALIASES).forEach(([acr, aliases]) => {
    for (const alias of aliases) {
      const aTokens = [...tokenSet(alias)];
      if (!aTokens.length) continue;
      if (aTokens.every((t) => qTokens.has(t))) { out.add(acr); return; }
    }
  });
  return out;
}

function regionMatchScore(regionLabel, query) {
  if (!regionLabel || !query) return 0;
  const label = String(regionLabel);

  const queryAcrs = canonicalAcronyms(query);

  // 1. HARD REJECT — runs before every scoring path.
  for (const acr of queryAcrs) {
    if (isDisqualified(label, acr)) return 0;
  }

  // 2. Canonical intersection — the authoritative match.
  const labelAcrs = canonicalAcronymsForLabel(label);
  for (const a of labelAcrs) if (queryAcrs.has(a)) return 60;

  // 3. If the query named a SPECIFIC structure, a non-matching label is a miss.
  //    No loose fallback — this is what let "cerebellum" / "cerebellar lobule VII"
  //    score on a "cerebellar simplex lobule" query.
  if (queryAcrs.size > 0) return 0;

  // 4. Fallback for unresolved queries: every DISCRIMINATIVE label token must hit.
  const qTokens = tokenSet(query);
  const disc = contentTokens(label);
  if (!disc.length) return 0;                 // label is entirely generic words
  const allHit = disc.every((t) =>
    [...qTokens].some((q) =>
      q === t || (t.length >= 4 && q.startsWith(t)) || (q.length >= 4 && t.startsWith(q))));
  return allHit ? 35 : 0;
}

// Row-level relevance. The source-quote signal is a capped TIEBREAK (+5) applied
// only when the label already matched — a quote can never qualify a row alone.
function targetRelevance(target, query) {
  if (!target || typeof target !== 'object') return 0;
  const ccf = target.ccf_region || '';
  const verb = target.region_verbatim || '';

  const queryAcrs = canonicalAcronyms(query);
  for (const acr of queryAcrs) {
    if (isDisqualified(ccf, acr) || isDisqualified(verb, acr)) return 0;
  }

  const s = Math.max(regionMatchScore(ccf, query), regionMatchScore(verb, query));
  if (s <= 0) return 0;

  const quote = (target.source_quote || '').toLowerCase();
  const qWords = tokenize(query).filter((w) => !GENERIC_TOKENS.has(w));
  const quoteHits = qWords.filter((w) => quote.includes(w)).length;
  return s + Math.min(5, quoteHits);
}

function queryIsRegional(query) {
  return canonicalAcronyms(query).size > 0;
}

function scoreText(words, text) {
  if (!words.length) return 0;
  const lower = (text || '').toLowerCase();
  return words.reduce((acc, w) => acc + (lower.includes(w) ? 1 : 0), 0);
}


export function createLiteratureSearch({ structuredIndex, passageIndex, literaturePapers, injectionIndex }) {
  function getMergedLiteraturePool() {
    const pool = new Map();
    structuredIndex.forEach((rec, key) => {
      const targets = (rec.targets || []).filter((t) => t && typeof t === 'object');
      const regionText = targets.map((t) => `${t.ccf_region || ''} ${t.region_verbatim || ''}`).join(' ');
      pool.set(key, {
        pmid: rec.pmid,
        regions: [...new Set(targets.map((t) => t.ccf_region).filter(Boolean))],
        regionText, title: null, methodsText: '', passageText: '', passages: [],
        structuredTargets: targets,
      });
    });
    passageIndex.forEach((rec, key) => {
      const pText = (rec.passages || []).map((p) => p.text).join(' ');
      const existing = pool.get(key);
      if (existing) {
        existing.title = existing.title || rec.title || null;
        existing.passages = rec.passages || [];
        existing.passageText = pText;
        (rec.ccf_regions || []).forEach((r) => { if (r && !existing.regions.includes(r)) existing.regions.push(r); });
      } else {
        pool.set(key, {
          pmid: rec.pmid, regions: [...(rec.ccf_regions || [])],
          regionText: (rec.ccf_regions || []).join(' '), title: rec.title || null,
          methodsText: '', passageText: pText, passages: rec.passages || [], structuredTargets: [],
        });
      }
    });
    literaturePapers.forEach((p) => {
      const key = String(p.pmid);
      const existing = pool.get(key);
      if (existing) {
        existing.methodsText = p.methods || existing.methodsText;
        (p.regions || []).forEach((r) => { if (r && !existing.regions.includes(r)) existing.regions.push(r); });
      } else {
        pool.set(key, {
          pmid: p.pmid, regions: [...(p.regions || [])], regionText: (p.regions || []).join(' '),
          title: null, methodsText: p.methods || '', passageText: '', passages: [], structuredTargets: [],
        });
      }
    });
    return [...pool.values()];
  }

  const RAT_SIGNALS = /\brats?\b|\bsprague[- ]dawley\b|\bwistar\b|\blong[- ]evans\b|\bfischer\s*344\b/i;
  const MOUSE_SIGNALS = /\bmice\b|\bmouse\b|\bc57bl[\\/\s-]/i;
  function isMousePaper(entry) {
    const indexed = injectionIndex.get(String(entry.pmid));
    if (indexed?.species) return indexed.species !== 'rat';
    const structText = (entry.structuredTargets || []).map((t) => t.source_quote || '').join(' ');
    const t = `${entry.title || ''} ${entry.methodsText.slice(0, 800)} ${entry.passageText.slice(0, 400)} ${structText.slice(0, 400)}`;
    return !(RAT_SIGNALS.test(t) && !MOUSE_SIGNALS.test(t));
  }

  // ── Broad-region detection ────────────────────────────────────────────────
  // Broad if: the query names a parent structure, does NOT resolve to any
  // specific acronym, and the user hasn't explicitly asked for everything.
  function detectBroadQuery(query) {
    if (!query) return null;
    if (BROAD_OVERRIDE_RE.test(query)) return null;
    if (canonicalAcronyms(query).size > 0) return null;   // named something specific
    for (const [key, spec] of Object.entries(BROAD_REGIONS)) {
      if (spec.test.test(query)) return { key, ...spec };
    }
    return null;
  }

  // Inventory the substructures ACTUALLY present in the corpus for a parent.
  // Grouped by canonical acronym where the label resolves, so "VM thal" and
  // "ventromedial thalamus" collapse into one option.
  function subregionsFor(spec, topN = 14) {
    const groups = new Map();   // displayKey -> { label, pmids:Set, rows:number }
    structuredIndex.forEach((rec) => {
      (rec.targets || []).forEach((t) => {
        if (!t || typeof t !== 'object') return;
        const label = String(t.ccf_region || t.region_verbatim || '').trim();
        if (!label) return;
        if (!spec.child.test(label)) return;
        if (spec.selfOnly && spec.selfOnly.test(label)) return;   // parent restated
        const hasCoord = t.ap_mm != null || t.ml_mm != null || t.dv_mm != null;
        if (!hasCoord) return;
        const acrs = [...canonicalAcronymsForLabel(label)];
        const display = acrs.length ? acrs[0] : label;
        const pretty = acrs.length ? `${acrs[0]} (${label})` : label;
        if (!groups.has(display)) groups.set(display, { label: pretty, pmids: new Set(), rows: 0 });
        const g = groups.get(display);
        g.pmids.add(String(rec.pmid));
        g.rows += 1;
      });
    });
    return [...groups.values()]
      .map((g) => ({ label: g.label, papers: g.pmids.size, rows: g.rows }))
      .sort((a, b) => b.papers - a.papers || b.rows - a.rows)
      .slice(0, topN);
  }

  function getRelevantRefs(query, topN = PAPER_POOL_SIZE) {
    const words = tokenize(query);
    const lowerQuery = (query || '').toLowerCase();
    const regional = queryIsRegional(query);
    const requestedPmids = new Set(
      [...(query || '').matchAll(/\bpmid\s*[:#]?\s*(\d{5,9})\b/gi)]
        .map((match) => match[1])
    );
    const pool = getMergedLiteraturePool().filter((entry) =>
      isMousePaper(entry) &&
      (!requestedPmids.size || requestedPmids.has(String(entry.pmid)))
    );
    if (!pool.length) return [];

    const scored = pool.map((entry) => {
      const passageText = (entry.passages || []).map((p) => p.text).join(' ');
      const text = `${entry.pmid} ${entry.title || ''} ${entry.regionText} ${passageText.slice(0, 1500)} ${entry.methodsText.slice(0, 1000)}`;
      let score = scoreText(words, text);

      let regionMatched = false;
      let bestRegion = 0;
      entry.regions.forEach((r) => {
        const s = regionMatchScore(r, query);
        if (s > bestRegion) bestRegion = s;
        if (s > 0) regionMatched = true;
      });
      score += bestRegion;

      const structTargets = entry.structuredTargets || [];
      const structWithCoords = structTargets.filter(
        (t) => t.ap_mm != null || t.ml_mm != null || t.dv_mm != null);

      const matchingTargets = structWithCoords
        .map((t) => ({ t, s: targetRelevance(t, query) }))
        .filter((x) => (regional ? x.s >= MIN_ROW_SCORE : x.s > 0))
        .sort((a, b) => b.s - a.s);

      if (matchingTargets.length) { regionMatched = true; score += 5; }
      if (lowerQuery.includes(String(entry.pmid))) score += 50;

      return {
        entry: {
          ...entry, structWithCoords, matchingTargets,
          hasStructured: structWithCoords.length > 0,
          species: injectionIndex.get(String(entry.pmid))?.species || null,
          regionMatched,
        },
        score,
      };
    });

    // For a regional query, a paper with no matching row is NOISE — drop it so
    // it can never appear in the prompt claiming "no other targets".
    return scored
      .filter((s) => (regional ? s.entry.matchingTargets.length > 0 : s.score > 0))
      .sort((a, b) => b.score - a.score || (parseInt(b.entry.pmid, 10) || 0) - (parseInt(a.entry.pmid, 10) || 0))
      .slice(0, topN)
      .map((s) => s.entry);
  }

  // Flatten every matching row across all papers into one globally-ranked list.
  function buildRowList(query) {
    const refs = getRelevantRefs(query);
    const regional = queryIsRegional(query);
    const rows = [];
    refs.forEach((entry) => {
      const targets = regional
        ? entry.matchingTargets
        : (entry.structWithCoords || []).map((t) => ({ t, s: targetRelevance(t, query) }));
      targets.forEach(({ t, s }) => {
        if (regional && s < MIN_ROW_SCORE) return;
        rows.push({ pmid: entry.pmid, title: entry.title, species: entry.species, target: t, score: s });
      });
    });
    rows.sort((a, b) => b.score - a.score ||
      (parseInt(b.pmid, 10) || 0) - (parseInt(a.pmid, 10) || 0));
    return { rows, refs };
  }

  return { detectBroadQuery, subregionsFor, buildRowList };
}

export { canonicalAcronyms, canonicalAcronymsForLabel, isDisqualified, regionMatchScore, scoreText, tokenize };
