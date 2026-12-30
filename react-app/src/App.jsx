import { useEffect, useRef, useState } from 'react';
import { Send, Sparkles, Wrench, BookOpen, Sun, Moon, Trash2, Download, AlertTriangle, Compass } from 'lucide-react';
import MarkdownMessage from './MarkdownMessage.jsx';
import AllenAtlasViewer from './components/AllenAtlasViewer.jsx';
import { canonicalAcronyms, canonicalAcronymsForLabel, createLiteratureSearch, isDisqualified, regionMatchScore, scoreText, tokenize } from './literatureSearch.js';

const WORKER_BASE = import.meta.env.VITE_WORKER_URL;

const TABS = [
  { id: 'chat', label: 'Assistant', icon: Sparkles },
  { id: 'atlas', label: 'Atlas Navigator', icon: Compass },
  { id: 'hardware', label: 'Hardware Reference', icon: Wrench },
  { id: 'literature', label: 'Surgical Literature', icon: BookOpen },
];

// ─────────────────────────────────────────────────────────────────────────────
// PAGINATION — rows are paginated GLOBALLY across all papers. A single paper
// rarely has >10 rows matching one region, so per-paper paging left whole papers
// stranded outside the pool while "show more" had nothing to give.
// ─────────────────────────────────────────────────────────────────────────────
const ROW_PAGE_SIZE = 10;

const MORE_REQUEST_RE =
  /^\s*(y|yes|yep|yeah|sure|ok|okay|please)\s*[.!]?\s*$|\bshow\s+more\b|\bmore\s+(rows|targets|coordinates|results|papers|entries)\b|\b(show|list|see|give|display)\s+(me\s+)?(the\s+)?(rest|remaining|others|next|all)\b|\bnext\s+(10|ten|page)\b|\bthe\s+rest\b/i;

function isMoreRequest(msg) {
  return MORE_REQUEST_RE.test(msg || '');
}

function fmtCoord(v) {
  if (v === null || v === undefined || v === '') return 'not stated';
  return String(v);
}
function fmtNum(v, unit) {
  if (v === null || v === undefined || v === '') return 'not stated';
  return `${v}${unit || ''}`;
}

// ── Manual region corrections ────────────────────────────────────────────────
function looseEq(a, b) {
  if (a === null || a === undefined || b === null || b === undefined) return a === b;
  if (String(a).trim().toLowerCase() === String(b).trim().toLowerCase()) return true;
  const an = Number(a), bn = Number(b);
  return Number.isFinite(an) && Number.isFinite(bn) && an === bn;
}
function targetMatches(target, match) {
  if (!match || match.all === true) return true;
  return Object.entries(match).every(([k, v]) => looseEq(target[k], v));
}
function applyCorrections(structuredObj, correctionsObj) {
  let applied = 0, dropped = 0;
  if (!correctionsObj || typeof correctionsObj !== 'object') return { applied, dropped };
  Object.entries(correctionsObj).forEach(([pmid, spec]) => {
    const rec = structuredObj[String(pmid)];
    if (!rec || !Array.isArray(rec.targets)) return;
    const rules = Array.isArray(spec?.corrections) ? spec.corrections : [];
    if (!rules.length) return;
    rec.targets = rec.targets.reduce((keep, t) => {
      if (!t || typeof t !== 'object') { keep.push(t); return keep; }
      let target = t, remove = false;
      rules.forEach((rule) => {
        if (!targetMatches(target, rule.match)) return;
        if (rule.drop) { remove = true; dropped++; return; }
        target = { ...target, ...(rule.set || {}), corrected: true,
          corrected_from: target.ccf_region || null, correction_note: spec.note || null };
        applied++;
      });
      if (!remove) keep.push(target);
      return keep;
    }, []);
  });
  return { applied, dropped };
}

export default function App() {
  const [theme, setTheme] = useState(() => {
    if (typeof window === 'undefined') return 'dark';
    return localStorage.getItem('ni-theme') || 'dark';
  });
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('ni-theme', theme);
  }, [theme]);

  const [activeTab, setActiveTab] = useState('chat');
  const [selectedModel, setSelectedModel] = useState('gpt-5.5');

  const [hardwareKb, setHardwareKb] = useState([]);
  const [syringeDb, setSyringeDb] = useState(null);
  const [literaturePapers, setLiteraturePapers] = useState([]);
  const [injectionIndex, setInjectionIndex] = useState(new Map());
  const [passageIndex, setPassageIndex] = useState(new Map());
  const [structuredIndex, setStructuredIndex] = useState(new Map());
  const [dataError, setDataError] = useState('');

  const [chatMessages, setChatMessages] = useState([]);
  const [chatInput, setChatInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [loadingStatus, setLoadingStatus] = useState('');
  const [atlasTarget, setAtlasTarget] = useState(null);
  const chatContainerRef = useRef(null);

  // Retrieval state. lastQueryRef keeps the ORIGINAL user query so "show more"
  // re-retrieves identically — assistant text must never enter the query.
  const lastQueryRef = useRef('');
  const rowLimitRef = useRef(ROW_PAGE_SIZE);
  const totalRowsRef = useRef(0);

  useEffect(() => {
    fetch('data/hardware-kb.json').then((r) => r.json()).then(setHardwareKb).catch(() => {});
    fetch('data/hamilton-syringes.json').then((r) => r.json()).then(setSyringeDb).catch(() => {});
    fetch('data/stereotaxic-protocols.json').then((r) => r.json()).then(setLiteraturePapers).catch(() => {});
    fetch('data/injection-coordinates.json').then((r) => r.json())
      .then((arr) => setInjectionIndex(new Map(arr.map((rec) => [String(rec.pmid), rec]))))
      .catch(() => {});
    fetch('data/injection-passages.json').then((r) => r.json())
      .then((arr) => setPassageIndex(new Map(arr.map((rec) => [String(rec.pmid), rec]))))
      .catch(() => {});
    Promise.all([
      fetch('data/injection-structured.json').then((r) => r.json()),
      fetch('data/region-corrections.json').then((r) => r.json()).catch(() => ({})),
    ])
      .then(([obj, corr]) => {
        applyCorrections(obj, corr);
        const entries = Object.entries(obj)
          .filter(([, rec]) => rec && Array.isArray(rec.targets))
          .map(([pmid, rec]) => [String(pmid), { ...rec, pmid: rec.pmid || pmid }]);
        setStructuredIndex(new Map(entries));
      })
      .catch(() => setDataError((e) => e || 'Could not load injection-structured.json'));
  }, []);

  useEffect(() => {
    if (chatContainerRef.current) {
      chatContainerRef.current.scrollTop = chatContainerRef.current.scrollHeight;
    }
  }, [chatMessages, isLoading]);

  function getRelevantHardware(query, topN = 6) {
    const words = tokenize(query);
    const scored = hardwareKb.map((entry) => ({
      entry, score: scoreText(words, entry.title + ' ' + entry.content + ' ' + entry.category),
    }));
    return scored.filter((s) => s.score > 0).sort((a, b) => b.score - a.score).slice(0, topN).map((s) => s.entry);
  }

  const { detectBroadQuery, subregionsFor, buildRowList } = createLiteratureSearch({ structuredIndex, passageIndex, literaturePapers, injectionIndex });

  function buildSystemPrompt(query, rowLimit, searchResult) {
    const hwHits = getRelevantHardware(query);

    const syringeTable = syringeDb
      ? syringeDb.syringes.map((s) =>
        `${s.displayName}: ${s.divNlPerMm.toFixed(3)} nL/mm, barrel OD ${s.barrelOdMm} mm, stroke ${s.strokeLengthMm} mm, fits current hardware: ${s.hardwareCompatible ? 'YES' : 'NO'}`
      ).join('\n') +
        (syringeDb.genericReference || []).map((g) => `${g.series}: fits current hardware: NO${g.note ? ' — ' + g.note : ''}`).join('\n')
      : '(syringe database loading)';

    const hwContext = hwHits.length
      ? hwHits.map((h) => `[${h.category}] ${h.title}: ${h.content}`).join('\n\n')
      : '(no directly matching hardware KB entries)';

    // ── BROAD QUERY → ask for clarification instead of guessing ──────────────
    const { broad, subs, rows } = searchResult;
    if (broad) {
      const options = subs.length
        ? subs.map((s) => `- **${s.label}** — ${s.papers} paper${s.papers === 1 ? '' : 's'}, ${s.rows} coordinate row${s.rows === 1 ? '' : 's'}`).join('\n')
        : '(no indexed substructures found for this parent region)';

      const content = `You are the UD Neuroinjector Assistant.

The user asked about **${broad.label}**, which is a LARGE PARENT STRUCTURE, not a single injection target. Stereotaxic coordinates differ substantially between its substructures, so answering with any particular substructure's coordinates would be misleading.

## YOUR TASK THIS TURN — ASK FOR CLARIFICATION. DO NOT GIVE COORDINATES.
1. In ONE short sentence, explain that "${broad.label}" spans multiple distinct targets with very different coordinates, so you need to know which one.
2. Present the list below EXACTLY as given — same labels, same counts — as a markdown bulleted list under a short heading like "Indexed ${broad.label} targets:".
3. Close with one line inviting the user to reply with a specific structure (or to say "all ${broad.label}" for a broad survey).
4. Output NO coordinate table this turn. Do NOT cite any PMID. Do NOT invent coordinates, regions, or counts. Do NOT add substructures that are not in the list.
5. Keep the whole reply under ~120 words.

## INDEXED SUBSTRUCTURES OF ${broad.label.toUpperCase()} (verbatim — do not alter)
${options}`;
      return { role: 'system', content, mode: 'clarify', total: 0 };
    }

    const total = rows.length;
    const end = Math.min(rowLimit, total);
    const shown = rows.slice(0, end);

    // Group shown rows by paper for a compact, unambiguous citation block.
    const byPaper = new Map();
    shown.forEach((r, i) => {
      if (!byPaper.has(r.pmid)) byPaper.set(r.pmid, { title: r.title, species: r.species, items: [] });
      byPaper.get(r.pmid).items.push({ n: i + 1, t: r.target });
    });

    const citationPool = byPaper.size
      ? [...byPaper.entries()].map(([pmid, g]) => {
        const header = `PMID:${pmid}${g.title ? ` — "${g.title}"` : ''}${g.species ? ` (${g.species})` : ''}`;
        const lines = g.items.map(({ n, t }) => {
          const region = t.ccf_region || t.region_verbatim || 'unspecified region';
          const corr = t.corrected ? ' [human-corrected]' : '';
          const quote = (t.source_quote || '').trim();
          return `   ROW ${n}: ${region}${corr} — AP ${fmtCoord(t.ap_mm)}, ML ${fmtCoord(t.ml_mm)}, DV ${fmtCoord(t.dv_mm)} mm (ref: ${t.reference || 'not stated'}); volume ${fmtNum(t.volume_nl, ' nL')}; rate ${fmtNum(t.rate_nl_min, ' nL/min')}` +
            (quote ? `\n      source_quote: "${quote}"` : '\n      source_quote: —');
        }).join('\n');
        return `${header}\n${lines}\n   Verify: https://pubmed.ncbi.nlm.nih.gov/${pmid}/`;
      }).join('\n\n')
      : '(no indexed coordinate rows match this query)';

    const paginationBlock = total > end
      ? `PAGINATION: You have been given ROWS 1–${end} of ${total} total matching rows.
RENDER ALL ${end} ROWS LISTED ABOVE — every single one, in one table.
Rows beyond ${end} are NOT in your context; do not guess them.
Do NOT reference row numbers from any previous turn — only the ROW numbers above are real.
After the table, close with exactly this line:

> Showing rows 1–${end} of ${total} matching rows. Reply **"show more"** for the next ${ROW_PAGE_SIZE}.`
      : `PAGINATION: All ${total} matching row(s) are listed above. RENDER ALL OF THEM.
Do NOT mention pagination, row counts, or offer to show more.`;

    const firmwareRules = `
## ARDUINO FIRMWARE BEHAVIOR & KINEMATICS (.ino Specification)
- **Direct Volumetric Inputs:** The firmware natively prompts for **Flow Rate in nL/min** (0.1–1000 nL/min) and **Volume in nL** (0.1–500 nL) via Serial.
- **Automated Step Math:** Do NOT calculate manual plunger travel speeds. The firmware computes motor kinematics internally:
  * getsteps(vol) = (vol * 1600) / (syringe_div * 0.6096)
  * getsteppsec(flow) = ((flow / syringe_div) / 0.6096) / 60.0 * 1600
  * Lead Screw Pitch: 0.6096 mm/rev; Motor Resolution: 1600 steps/rev
- **Syringe Presets (syringe_div):** Opt1 Hamilton 7000.5 → 8.333 nL/mm; Opt2 Hamilton 7001 → 16.667 nL/mm; Opt3 Custom (1–1000 nL/mm).
- **Serial Modes:** 1=Extraction, 2=Injection, 3=Manual Joystick (A2), 4=Syringe Selection.
- **Hardware:** Start button Pin 13, live 1 Hz % + remaining-time countdown, pause/resume drift compensation (Pin 13), end-stop safety switch Pin 12.
`;

    const content = `You are the UD Neuroinjector Assistant: a troubleshooting helper for the open-source UD Neuroinjector automated stereotaxic injector, and a rodent stereotaxic surgery assistant.

Only answer questions about: (1) building/wiring/flashing/troubleshooting the UD Neuroinjector, (2) Hamilton syringe compatibility, or (3) designing/troubleshooting rodent stereotaxic microinjection procedures. Otherwise decline briefly.

PROCEDURE GUIDANCE: give stereotaxic coordinates, total volume (nL), and flow rate (nL/min). The user enters nL/min and nL directly in the device serial menu — no plunger-speed math.

## HOW THE COORDINATE DATA WAS EXTRACTED
- Coordinates are mm. "midline" ML = 0. Caudal/posterior to bregma = negative AP. DV is depth; "below pial/dura/skull" sets the reference accordingly, else bregma or lambda as stated.
- A value may be a single number OR a range string ("0.1 to 0.5") — report ranges verbatim, never average them.
- Volume/rate are normalized to nL. Treat sub-1 nL volumes as "not stated (source value unreliable)".
- BILATERAL injections appear as TWO rows (ML +X and −X) sharing AP/DV — report both.
- Each ROW is one physical injection site.

## CITATION RULES — HARD CONSTRAINTS
1. Cite ONLY PMIDs listed below. NEVER invent or recall a PMID. Format exactly [PMID:XXXXXXX].
2. NEVER attach a coordinate to a PMID unless listed under that PMID below. Never transfer values between papers.
3. TABLE RULE: for coordinate queries, output a GitHub markdown table with EXACTLY: Paper (PMID) | Region(s) | AP (mm) | ML (mm) | DV (mm) | Reference | Volume | Rate | Source quote. The Source quote column MUST contain the verbatim source_quote for that row ("—" if none). No Notes column.
4. Report AP/ML/DV/reference/volume/rate EXACTLY as given. Never re-derive or round. Write "not stated" ONLY where the row literally says so.
5. REGION AUTHORITY: the region shown IS the validated structure. Report it specifically — never downgrade to a parent (not "Cerebellum" for SIM, not "Hippocampus" for CA1). You may expand an acronym for clarity.
6. Report range values in full, never collapsed to one endpoint.
7. REGION BINDING: coordinates belong ONLY to the region on their own row. Bregma- and lambda-referenced values are NOT interchangeable.
8. If no row matches the requested region, say so plainly in prose and give general atlas guidance. NEVER substitute a different structure's coordinates.
9. Never output an empty table. If there are no rows, answer in prose.
10. Only cite a PMID if you display at least one of its rows.
11. Close literature answers with a one-line reminder that this is not a substitute for IACUC-approved protocols or veterinary/atlas verification.

${paginationBlock}

${firmwareRules}

## CURRENT NEUROINJECTOR HARDWARE KNOWLEDGE
${hwContext}

## HAMILTON SYRINGE COMPATIBILITY TABLE
${syringeTable}

## MATCHING COORDINATE ROWS (${end} of ${total} shown, most relevant first)
${citationPool}`;

    return { role: 'system', content, mode: 'answer', total };
  }

  async function* streamSSE(response) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (payload === '[DONE]') return;
        try {
          const json = JSON.parse(payload);
          const delta = json.choices?.[0]?.delta?.content;
          if (delta) yield delta;
        } catch { /* skip malformed chunk */ }
      }
    }
  }

  async function callModel(deployment, messages, onToken) {
    if (!WORKER_BASE) throw new Error('VITE_WORKER_URL is not configured — see react-app/README.md.');
    const url = `${WORKER_BASE}/openai/deployments/${deployment}/chat/completions?api-version=2024-10-21`;
    const response = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages, max_completion_tokens: 4000, stream: true }),
    });
    if (!response.ok) {
      const raw = await response.text().catch(() => '');
      const msg = (() => { try { return JSON.parse(raw)?.error?.message || ''; } catch { return raw; } })();
      throw new Error(`${deployment} error ${response.status}: ${msg || response.statusText}`);
    }
    let full = '';
    for await (const token of streamSSE(response)) { full += token; onToken(full); }
    return full;
  }

  function linkifyPmids(text) {
    return (text || '').replace(/\[PMID:(\d{5,9})\](?!\()/g,
      (_, pmid) => `[[PMID:${pmid}]](https://pubmed.ncbi.nlm.nih.gov/${pmid}/)`);
  }

  function searchLiterature(query) {
    return new Promise((resolve, reject) => {
      const worker = new Worker(new URL('./literatureSearch.worker.js', import.meta.url), { type: 'module' });
      worker.onmessage = ({ data }) => {
        worker.terminate();
        if (data.error) reject(new Error(`Paper search failed: ${data.error}`));
        else resolve(data.result);
      };
      worker.onerror = (event) => {
        worker.terminate();
        reject(new Error(`Paper search failed: ${event.message || 'worker error'}`));
      };
      worker.onmessageerror = () => {
        worker.terminate();
        reject(new Error('Paper search failed: could not read worker response'));
      };
      try {
        worker.postMessage({ query, structuredIndex, passageIndex, literaturePapers, injectionIndex });
      } catch (error) {
        worker.terminate();
        reject(error);
      }
    });
  }

  async function handleChat(userMessage) {
    if (!userMessage.trim()) return;
    setIsLoading(true);
    setChatInput('');
    const newMessage = { role: 'user', content: userMessage };
    const updatedMessages = [...chatMessages, newMessage];
    const streamingIdx = updatedMessages.length;
    setChatMessages([...updatedMessages, { role: 'assistant', content: '' }]);

    try {
      setLoadingStatus('Searching papers…');

      // Retrieval uses ONLY the user's own words. Feeding prior assistant output
      // back in polluted the query with every region it mentioned, so identical
      // questions returned different papers depending on chat history.
      const wantsMore = isMoreRequest(userMessage) && lastQueryRef.current;
      const ragQuery = wantsMore ? lastQueryRef.current : userMessage;

      if (wantsMore) {
        if (rowLimitRef.current < totalRowsRef.current) rowLimitRef.current += ROW_PAGE_SIZE;
      } else {
        lastQueryRef.current = userMessage;
        rowLimitRef.current = ROW_PAGE_SIZE;
      }

      await new Promise((resolve) => setTimeout(resolve, 0));
      const searchResult = await searchLiterature(ragQuery);
      const systemPrompt = buildSystemPrompt(ragQuery, rowLimitRef.current, searchResult);
      totalRowsRef.current = systemPrompt.total || 0;
      const messagesWithSystem = [
        { role: systemPrompt.role, content: systemPrompt.content },
        ...updatedMessages,
      ];

      setLoadingStatus(`Waiting for ${selectedModel} to respond…`);

      let firstToken = true;
      const onToken = (partial) => {
        if (firstToken && partial) { firstToken = false; setLoadingStatus(''); }
        setChatMessages((prev) => {
          const next = [...prev];
          next[streamingIdx] = { role: 'assistant', content: partial };
          return next;
        });
      };

      const responseText = await callModel(selectedModel, messagesWithSystem, onToken);
      setChatMessages((prev) => {
        const next = [...prev];
        next[streamingIdx] = { role: 'assistant', content: linkifyPmids(responseText) };
        return next;
      });
    } catch (error) {
      setChatMessages((prev) => {
        const next = [...prev];
        next[streamingIdx] = { role: 'assistant', content: `⚠️ **Error**: ${error.message}` };
        return next;
      });
    } finally {
      setIsLoading(false);
      setLoadingStatus('');
    }
  }

  function clearChat() {
    if (chatMessages.length === 0) return;
    if (window.confirm('Clear the conversation? This cannot be undone.')) {
      setChatMessages([]);
      lastQueryRef.current = '';
      rowLimitRef.current = ROW_PAGE_SIZE;
      totalRowsRef.current = 0;
    }
  }

  function downloadChat() {
    const transcript = chatMessages
      .filter((message) => message.content)
      .map((message) => `## ${message.role === 'user' ? 'You' : 'Assistant'}\n\n${message.content}`)
      .join('\n\n');
    const blob = new Blob([`# Neuroinjector Assistant conversation\n\n${transcript}\n`], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `neuroinjector-chat-${new Date().toISOString().slice(0, 10)}.md`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function askAboutAtlasTarget() {
    if (!atlasTarget) return;
    const regionLabel = atlasTarget.name ? `${atlasTarget.region} (${atlasTarget.name})` : atlasTarget.region;
    setChatInput(`What injection protocol, volume, and flow rate would you recommend for targeting ${regionLabel} in mice, around AP ${atlasTarget.ap} mm, ML ${atlasTarget.ml} mm, DV ${atlasTarget.dv} mm from Bregma?`);
    setActiveTab('chat');
  }

  // ── Console debug helpers ─────────────────────────────────────────────────
  useEffect(() => {
    window.niCheck = (label, query) => {
      const qAcrs = [...canonicalAcronyms(query)];
      const lAcrs = [...canonicalAcronymsForLabel(label)];
      const dq = qAcrs.filter((a) => isDisqualified(label, a));
      const score = regionMatchScore(label, query);
      console.log(`niCheck("${label}", "${query}")`);
      console.log(`   query acronyms : [${qAcrs.join(', ') || '—'}]`);
      console.log(`   label acronyms : [${lAcrs.join(', ') || '—'}]`);
      console.log(`   disqualified by: [${dq.join(', ') || 'none'}]`);
      console.log(`   SCORE          : ${score}`);
      return score;
    };

    window.niBroad = (query) => {
      const b = detectBroadQuery(query);
      if (!b) { console.log(`niBroad("${query}") → not broad (specific or override)`); return null; }
      const subs = subregionsFor(b);
      console.log(`niBroad("${query}") → BROAD: ${b.label}`);
      subs.forEach((s) => console.log(`   ${s.label} — ${s.papers} papers, ${s.rows} rows`));
      return subs;
    };

    window.niDebug = (query) => {
      const b = detectBroadQuery(query);
      if (b) { console.log(`"${query}" is BROAD (${b.label}) → would ask for clarification`); return window.niBroad(query); }
      const { rows, refs } = buildRowList(query);
      console.log(`niDebug("${query}") → ${refs.length} papers, ${rows.length} matching rows` +
        ` | page 1 shows rows 1–${Math.min(ROW_PAGE_SIZE, rows.length)}`);
      rows.slice(0, 25).forEach((r, i) => {
        const t = r.target;
        console.log(`  ${String(i + 1).padStart(2)}. [${r.score}] ${r.pmid}  ${t.ccf_region || t.region_verbatim} | AP ${t.ap_mm} ML ${t.ml_mm} DV ${t.dv_mm} ref ${t.reference}`);
      });
      if (rows.length > 25) console.log(`  … ${rows.length - 25} more`);
      return rows.length;
    };

    return () => { delete window.niDebug; delete window.niCheck; delete window.niBroad; };
  }, [structuredIndex, passageIndex, literaturePapers, injectionIndex]);

  const examplePrompts = [
    'My injector shows no serial output after flashing new firmware — what should I check?',
    'Will a Hamilton Neuros 65458-01 syringe fit my current build?',
    'What AP/ML/DV coordinates and infusion rate are typical for cerebellar simplex lobule injections in mice?',
    'The injected volume seems consistently too low — what could cause that?',
  ];

  const structuredCount = structuredIndex.size;

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <Sparkles size={20} />
          <span>Neuroinjector Assistant</span>
        </div>
        <nav className="tabs">
          {TABS.map((tab) => {
            const Icon = tab.icon;
            return (
              <button key={tab.id} className={activeTab === tab.id ? 'tab active' : 'tab'}
                onClick={() => setActiveTab(tab.id)}>
                <Icon size={16} /> {tab.label}
              </button>
            );
          })}
        </nav>
        <button className="theme-toggle" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
          {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
          <span className="theme-label">{theme === 'dark' ? 'Light mode' : 'Dark mode'}</span>
        </button>
        <p className="disclaimer">
          <AlertTriangle size={12} /> AI can make mistakes. Not a substitute for IACUC-approved
          protocols or veterinary guidance. Verify hardware steps against the assembly PDF.
        </p>
      </aside>

      <main className="main">
        {activeTab === 'chat' && (
          <div className="chat-view">
            <div className="chat-toolbar">
              <div className="model-picker">
                <button className={selectedModel === 'gpt-5.5' ? 'active' : ''} onClick={() => setSelectedModel('gpt-5.5')}>GPT-5.5</button>
                <button className={selectedModel === 'gpt-5.4' ? 'active' : ''} onClick={() => setSelectedModel('gpt-5.4')}>GPT-5.4</button>
              </div>
              {chatMessages.length > 0 && (
                <div className="chat-actions">
                  <button className="icon-btn download-btn" onClick={downloadChat} disabled={isLoading} title="Download chat as Markdown"><Download size={14} /> Download</button>
                  <button className="icon-btn" onClick={clearChat} disabled={isLoading} title="Clear chat"><Trash2 size={14} /> Clear</button>
                </div>
              )}
            </div>

            <div className="messages" ref={chatContainerRef}>
              {chatMessages.length === 0 ? (
                <div className="empty-state">
                  <Sparkles size={40} />
                  <h2>UD Neuroinjector Assistant</h2>
                  <p>Ask about hardware troubleshooting, syringe compatibility, or rodent stereotaxic injection procedures.</p>
                  {dataError && <p className="error">{dataError}</p>}
                  <div className="example-prompts">
                    {examplePrompts.map((p, i) => (
                      <button key={i} onClick={() => setChatInput(p)}>{p}</button>
                    ))}
                  </div>
                </div>
              ) : (
                chatMessages.map((msg, idx) => (
                  <div key={idx} className={`bubble-row ${msg.role}`}>
                    <div className="bubble">
                      {msg.role === 'user'
                        ? <p className="msg-p">{msg.content}</p>
                        : msg.content
                          ? <MarkdownMessage content={msg.content} />
                          : (
                            <div className="typing-status" role="status" aria-live="polite">
                              <div className="typing"><span /><span /><span /></div>
                              {loadingStatus && <span className="typing-label">{loadingStatus}</span>}
                            </div>
                          )}
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="input-bar">
              <textarea
                rows={1}
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !isLoading) {
                    e.preventDefault();
                    handleChat(chatInput);
                  }
                }}
                placeholder="Ask about hardware, syringes, or surgical procedures..."
                disabled={isLoading}
              />
              <button onClick={() => handleChat(chatInput)} disabled={isLoading || !chatInput.trim()}>
                <Send size={16} />
              </button>
            </div>
          </div>
        )}

        {activeTab === 'atlas' && (
          <div className="atlas-view">
            <AllenAtlasViewer onTargetSelect={setAtlasTarget} />
            <div className="atlas-side-panel">
              <h2>Atlas Navigator</h2>
              <p className="atlas-help">
                Search a CCFv3 structure (e.g. CA1, BLA, CP) or click directly on a coronal slice to
                estimate Bregma-relative AP/ML/DV coordinates, then send the target straight to the
                assistant for an injection protocol recommendation.
              </p>
              {atlasTarget ? (
                <div className="atlas-target-summary">
                  <h3>{atlasTarget.region}{atlasTarget.name ? ` — ${atlasTarget.name}` : ''}</h3>
                  <p>AP {atlasTarget.ap} mm · ML {atlasTarget.ml} mm · DV {atlasTarget.dv} mm</p>
                  <button className="primary-btn" onClick={askAboutAtlasTarget}>Ask assistant about this target</button>
                </div>
              ) : (
                <p className="atlas-help">No target selected yet.</p>
              )}
              <p className="atlas-attribution">
                Coordinates are estimated from the Allen Institute Mouse Brain CCFv3 (2020) reference
                atlas and are approximate — always verify against a printed stereotaxic atlas before surgery.
              </p>
            </div>
          </div>
        )}

        {activeTab === 'hardware' && (
          <div className="ref-view">
            <h2>Hardware Reference</h2>
            {hardwareKb.map((entry) => (
              <div key={entry.id} className="kb-card">
                <div className="kb-category">{entry.category}</div>
                <h3>{entry.title}</h3>
                <p>{entry.content}</p>
              </div>
            ))}
            {syringeDb && (
              <>
                <h2>Syringe Compatibility</h2>
                <table className="ref-table">
                  <thead><tr><th>Model</th><th>nL/mm</th><th>Barrel OD</th><th>Stroke</th><th>Fits current hardware</th></tr></thead>
                  <tbody>
                    {syringeDb.syringes.map((s) => (
                      <tr key={s.id}>
                        <td>{s.displayName}</td><td>{s.divNlPerMm.toFixed(3)}</td>
                        <td>{s.barrelOdMm} mm</td><td>{s.strokeLengthMm} mm</td>
                        <td>{s.hardwareCompatible ? 'Yes' : 'No'}</td>
                      </tr>
                    ))}
                    {(syringeDb.genericReference || []).map((g, i) => (
                      <tr key={i}><td>{g.series}</td><td>—</td><td>{g.barrelOdMm ?? '—'} mm</td><td>{g.strokeLengthMm ?? '—'}</td><td>No</td></tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
          </div>
        )}

        {activeTab === 'literature' && (
          <div className="ref-view">
            <h2>Surgical Literature Corpus</h2>
            <p>{structuredCount} papers with validated structured stereotaxic coordinates (OSC-distilled).</p>
            <div className="paper-list">
              {[...structuredIndex.values()].slice(0, 100).map((rec) => {
                const t = (rec.targets || []).find((x) => x && (x.ap_mm != null || x.ml_mm != null || x.dv_mm != null)) || (rec.targets || [])[0];
                const nMore = Math.max(0, (rec.targets || []).length - 1);
                return (
                  <div key={rec.pmid} className="paper-card">
                    <div className="paper-meta">
                      <a href={`https://pubmed.ncbi.nlm.nih.gov/${rec.pmid}/`} target="_blank" rel="noreferrer">PMID:{rec.pmid}</a>
                      <span>{t ? (t.ccf_region || t.region_verbatim || '') : ''}</span>
                    </div>
                    <p>
                      {t
                        ? `${t.ccf_region || t.region_verbatim || 'region'} — AP ${fmtCoord(t.ap_mm)}, ML ${fmtCoord(t.ml_mm)}, DV ${fmtCoord(t.dv_mm)} mm (ref: ${t.reference || 'n/s'})${nMore ? ` · +${nMore} more target(s)` : ''}`
                        : 'No structured coordinate extracted.'}
                    </p>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
