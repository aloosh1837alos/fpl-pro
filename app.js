// ============================================================
// FPL PRO COMMAND - 100% Live Official FPL API Web Application
// Zero hardcoded players, zero outdated data.
// ============================================================

const POS_MAP = {
  1: { short: 'GK', ar: 'حارس', color: 'bg-amber-500/20 text-amber-300 border-amber-500/30' },
  2: { short: 'DEF', ar: 'دفاع', color: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30' },
  3: { short: 'MID', ar: 'وسط', color: 'bg-sky-500/20 text-sky-300 border-sky-500/30' },
  4: { short: 'FWD', ar: 'هجوم', color: 'bg-rose-500/20 text-rose-300 border-rose-500/30' }
};

const CHIP_NAMES = {
  wildcard: { ar: 'وايلد كارد (Wildcard)', icon: '🃏', desc: 'تغيير التشكيلة بالكامل مجاناً' },
  bboost: { ar: 'بنش بوست (Bench Boost)', icon: '🚀', desc: 'احتساب نقاط الدكة الأربعة في الجولة' },
  '3xc': { ar: 'تريبل كابتن (Triple Captain)', icon: '👑', desc: 'مضاعفة نقاط الكابتن ×3 بدل ×2' },
  freehit: { ar: 'فري هيت (Free Hit)', icon: '⚡', desc: 'تشكيلة مؤقتة لجولة واحدة فقط' }
};

const state = {
  loading: true,
  loadingMsg: 'جاري الاتصال بسيرفرات الدوري الإنكليزي الرسمي...',
  error: null,

  // Core live data from FPL API
  bootstrap: null,
  fixtures: [],
  playersById: {},
  teamsById: {},
  currentGW: 1,
  nextGW: 1,

  // User data
  teamId: localStorage.getItem('fpl_team_id') || '',
  entry: null,
  history: null,
  picksData: null,
  liveData: null,
  liveById: {},

  // Navigation
  activeTab: 'squad', // squad | live | advisor | planner | fixtures | market | league | chips

  // Transfer Planner sandbox state
  plannerSquad: [], // array of { element, position, selling_price }
  plannerBank: 0,
  plannerOutId: null,
  plannerSearch: '',
  plannerPosFilter: 0,
  plannerMaxPrice: 16,
  plannerTransfersCount: 0,

  // Fixture Ticker state
  fdrWeeks: 6,
  fdrSort: 'overall', // overall | attack | defence

  // Market / Differentials state
  diffMaxOwn: 10,
  diffPos: 0,
  diffMaxPrice: 12,
  marketSubTab: 'prices', // prices | differentials

  // Mini-League & Rival Spy state
  selectedLeagueId: '',
  leagueData: null,
  leagueLoading: false,
  rivalSpy: null, // { rivalEntry, rivalPicks, rivalName, managerName }
  rivalLoading: false
};

// ---------------- API Helper ----------------
async function fplFetch(endpoint) {
  const res = await fetch(`/api/fpl?endpoint=${encodeURIComponent(endpoint)}`);
  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData.error || `HTTP ${res.status}`);
  }
  return res.json();
}

// ---------------- Data Processing Helpers ----------------
function getTeamShort(teamId) {
  return state.teamsById[teamId]?.short_name || '---';
}

function getTeamName(teamId) {
  return state.teamsById[teamId]?.name || '---';
}

function formatPrice(val) {
  return (val / 10).toFixed(1);
}

function getPlayerNextFixtures(teamId, count = 5, startGW = null) {
  const fromGW = startGW || state.nextGW || state.currentGW;
  const result = [];
  for (let gw = fromGW; gw < fromGW + count && gw <= 38; gw++) {
    const gwFixes = state.fixtures.filter(
      (f) => f.event === gw && (f.team_h === teamId || f.team_a === teamId)
    );
    if (gwFixes.length === 0) {
      result.push({ gw, blank: true, dgw: false, fixtures: [], avgDiff: 5 });
    } else {
      const mapped = gwFixes.map((f) => {
        const isHome = f.team_h === teamId;
        const oppId = isHome ? f.team_a : f.team_h;
        const diff = isHome ? f.team_h_difficulty : f.team_a_difficulty;
        return { oppShort: getTeamShort(oppId), oppId, isHome, diff };
      });
      const avgDiff = mapped.reduce((s, x) => s + x.diff, 0) / mapped.length;
      result.push({
        gw,
        blank: false,
        dgw: mapped.length > 1,
        fixtures: mapped,
        avgDiff
      });
    }
  }
  return result;
}

function calcPlayerScore(player) {
  const form = parseFloat(player.form) || 0;
  const epNext = parseFloat(player.ep_next) || 0;
  const xgi = parseFloat(player.expected_goal_involvements_per_90) || 0;
  const next5 = getPlayerNextFixtures(player.team, 5);
  const avgFDR = next5.reduce((s, x) => s + x.avgDiff, 0) / (next5.length || 1);
  const fdrScore = Math.max(0, (5 - avgFDR) * 12); // 0..48
  const availMult =
    player.status === 'a'
      ? 1
      : player.chance_of_playing_next_round != null
      ? player.chance_of_playing_next_round / 100
      : 0.4;

  const raw = (form * 5.5 + epNext * 4.5 + xgi * 18 + fdrScore) * availMult;
  return Math.min(99, Math.max(5, Math.round(raw)));
}

function evaluateSquad(picksList) {
  if (!picksList || picksList.length === 0) {
    return { total: 0, attack: 0, fdr: 0, form: 0, bench: 0, weakLinks: [] };
  }

  const starters = picksList.filter((p) => p.position <= 11);
  const bench = picksList.filter((p) => p.position > 11);

  let formSum = 0;
  let attackSum = 0;
  let fdrSum = 0;
  let availPenalty = 0;

  const scoredStarters = starters.map((pick) => {
    const pl = state.playersById[pick.element];
    if (!pl) return { pick, pl: null, score: 50, reasons: [] };

    const form = parseFloat(pl.form) || 0;
    const xgi = parseFloat(pl.expected_goal_involvements_per_90) || 0;
    const next5 = getPlayerNextFixtures(pl.team, 5);
    const avgFDR = next5.reduce((s, x) => s + x.avgDiff, 0) / (next5.length || 1);

    formSum += form;
    attackSum += xgi * 10 + (parseFloat(pl.ep_next) || 0);
    fdrSum += avgFDR;

    const reasons = [];
    if (pl.status !== 'a') {
      availPenalty += pl.status === 'i' || pl.status === 's' ? 8 : 4;
      reasons.push(pl.news || 'احتمالية عدم المشاركة / إصابة');
    }
    if (avgFDR >= 3.4) reasons.push(`جدول صعب جداً (متوسط الصعوبة ${avgFDR.toFixed(1)})`);
    if (form < 2.5) reasons.push(`فورمة منخفضة (${form})`);
    if (pl.minutes < 90 && state.currentGW > 3) reasons.push('قلة دقائق اللعب');

    return {
      pick,
      pl,
      score: calcPlayerScore(pl),
      avgFDR,
      form,
      reasons
    };
  });

  const avgForm = formSum / Math.max(1, starters.length);
  const avgFDR = fdrSum / Math.max(1, starters.length);

  const formScore = Math.min(100, Math.round((avgForm / 6.5) * 100));
  const fdrScore = Math.min(100, Math.max(15, Math.round(((4.5 - avgFDR) / 2.5) * 100)));
  const attackScore = Math.min(100, Math.round((attackSum / (starters.length * 8.5)) * 100));

  let benchScore = 0;
  bench.forEach((b) => {
    const pl = state.playersById[b.element];
    if (pl) {
      const f = parseFloat(pl.form) || 0;
      benchScore += pl.status === 'a' ? Math.min(25, 10 + f * 3.5) : 4;
    }
  });
  benchScore = Math.min(100, Math.round(benchScore));

  const total = Math.max(
    10,
    Math.min(
      99,
      Math.round(attackScore * 0.32 + fdrScore * 0.28 + formScore * 0.28 + benchScore * 0.12 - availPenalty * 0.6)
    )
  );

  const weakLinks = scoredStarters
    .filter((x) => x.pl)
    .sort((a, b) => a.score - b.score)
    .slice(0, 3);

  return { total, attack: attackScore, fdr: fdrScore, form: formScore, bench: benchScore, weakLinks };
}

// Live Bonus & Autosub Calculator
function computeLiveSummary() {
  if (!state.picksData || !state.liveData) return null;

  const picks = state.picksData.picks;
  const gwFixtures = state.fixtures.filter((f) => f.event === state.currentGW);

  // Compute provisional bonus (+3, +2, +1) per fixture from live BPS if official bonus not yet added
  const projectedBonusByPlayer = {};
  gwFixtures.forEach((fix) => {
    if (!fix.started) return;
    // Check if official bonus already finalized in fixture stats
    const bonusStat = (fix.stats || []).find((s) => s.identifier === 'bonus');
    const hasOfficialBonus = bonusStat && (bonusStat.h.length > 0 || bonusStat.a.length > 0);

    if (!hasOfficialBonus) {
      const bpsStat = (fix.stats || []).find((s) => s.identifier === 'bps');
      if (bpsStat) {
        const combined = [...(bpsStat.h || []), ...(bpsStat.a || [])].sort((a, b) => b.value - a.value);
        if (combined.length > 0) {
          let awarded = 0;
          let idx = 0;
          const ptsTable = [3, 2, 1];
          while (idx < combined.length && awarded < 3) {
            const val = combined[idx].value;
            const tied = [];
            while (idx < combined.length && combined[idx].value === val) {
              tied.push(combined[idx].element);
              idx++;
            }
            const pts = ptsTable[awarded] || 0;
            tied.forEach((elId) => {
              projectedBonusByPlayer[elId] = (projectedBonusByPlayer[elId] || 0) + pts;
            });
            awarded += tied.length;
          }
        }
      }
    }
  });

  // Determine fixture finished status per team
  const teamFinished = {};
  const teamStarted = {};
  gwFixtures.forEach((f) => {
    teamStarted[f.team_h] = teamStarted[f.team_h] || f.started;
    teamStarted[f.team_a] = teamStarted[f.team_a] || f.started;
    teamFinished[f.team_h] = f.finished_provisional || f.finished;
    teamFinished[f.team_a] = f.finished_provisional || f.finished;
  });

  const enriched = picks.map((p) => {
    const pl = state.playersById[p.element];
    const live = state.liveById[p.element]?.stats || {};
    const officialPts = live.total_points || 0;
    const projBonus = live.bonus > 0 ? 0 : projectedBonusByPlayer[p.element] || 0;
    const mins = live.minutes || 0;
    const finished = pl ? !!teamFinished[pl.team] : false;
    const started = pl ? !!teamStarted[pl.team] : false;
    return {
      ...p,
      pl,
      live,
      mins,
      officialPts,
      projBonus,
      totalWithProj: officialPts + projBonus,
      finished,
      started,
      subbedOut: false,
      subbedIn: false
    };
  });

  // Simulate Autosubs if not Bench Boost
  const isBB = state.picksData.active_chip === 'bboost';
  const starters = enriched.filter((x) => x.position <= 11);
  const bench = enriched.filter((x) => x.position > 11).sort((a, b) => a.position - b.position);
  const autoSubsLog = [];

  if (!isBB) {
    // GK sub
    const gkStarter = starters.find((x) => x.pl?.element_type === 1);
    const gkBench = bench.find((x) => x.pl?.element_type === 1);
    if (gkStarter && gkStarter.finished && gkStarter.mins === 0 && gkBench && gkBench.mins > 0) {
      gkStarter.subbedOut = true;
      gkBench.subbedIn = true;
      autoSubsLog.push({ out: gkStarter.pl.web_name, in: gkBench.pl.web_name });
    }

    // Outfield subs obeying min 3 DEF, 1 FWD
    const outfieldStarters = starters.filter((x) => x.pl?.element_type !== 1);
    const outfieldBench = bench.filter((x) => x.pl?.element_type !== 1);

    const activeOutfield = outfieldStarters.filter((x) => !(x.finished && x.mins === 0));
    const missingOutfield = outfieldStarters.filter((x) => x.finished && x.mins === 0);

    missingOutfield.forEach((miss) => {
      const defCount = activeOutfield.filter((x) => x.pl?.element_type === 2).length;
      const fwdCount = activeOutfield.filter((x) => x.pl?.element_type === 4).length;

      for (const b of outfieldBench) {
        if (b.subbedIn || b.mins === 0) continue;
        // Check formation constraints if we remove miss and add b
        const newDef = defCount + (b.pl.element_type === 2 ? 1 : 0);
        const newFwd = fwdCount + (b.pl.element_type === 4 ? 1 : 0);
        // Only allow if remaining slots can still satisfy min 3 DEF & 1 FWD
        if (miss.pl.element_type === 2 && defCount < 3 && b.pl.element_type !== 2) continue;
        if (miss.pl.element_type === 4 && fwdCount < 1 && b.pl.element_type !== 4) continue;

        miss.subbedOut = true;
        b.subbedIn = true;
        activeOutfield.push(b);
        autoSubsLog.push({ out: miss.pl.web_name, in: b.pl.web_name });
        break;
      }
    });
  }

  // Captain check (if captain finished with 0 mins, vice gets multiplier)
  const cap = starters.find((x) => x.is_captain);
  const vice = starters.find((x) => x.is_vice_captain);
  let capMultiplierTarget = cap?.element;
  if (cap && cap.finished && cap.mins === 0 && vice && vice.mins > 0) {
    capMultiplierTarget = vice.element;
  }

  let liveTotal = 0;
  let projBonusTotal = 0;
  let playedCount = 0;
  let toPlayCount = 0;

  enriched.forEach((p) => {
    const counts = isBB || (p.position <= 11 && !p.subbedOut) || p.subbedIn;
    if (counts) {
      let mult = 1;
      if (p.element === capMultiplierTarget) {
        mult = state.picksData.active_chip === '3xc' ? 3 : 2;
      }
      liveTotal += p.totalWithProj * mult;
      projBonusTotal += p.projBonus * mult;
      if (p.started) playedCount++;
      else toPlayCount++;
    }
  });

  const transferCost = state.picksData.entry_history?.event_transfers_cost || 0;

  return {
    enriched,
    liveTotal: liveTotal - transferCost,
    grossTotal: liveTotal,
    transferCost,
    projBonusTotal,
    playedCount,
    toPlayCount,
    autoSubsLog,
    isBB
  };
}

// ---------------- Data Loading ----------------
async function initApp() {
  state.loading = true;
  state.error = null;
  render();

  try {
    state.loadingMsg = 'جاري سحب بيانات الموسم الحالي من الدوري الإنكليزي...';
    render();

    const [bootstrap, fixtures] = await Promise.all([
      fplFetch('bootstrap-static/'),
      fplFetch('fixtures/')
    ]);

    state.bootstrap = bootstrap;
    state.fixtures = fixtures;

    state.playersById = {};
    bootstrap.elements.forEach((p) => {
      state.playersById[p.id] = p;
    });

    state.teamsById = {};
    bootstrap.teams.forEach((t) => {
      state.teamsById[t.id] = t;
    });

    const curEvent = bootstrap.events.find((e) => e.is_current) || bootstrap.events.find((e) => e.is_next) || bootstrap.events[0];
    const nextEvent = bootstrap.events.find((e) => e.is_next) || curEvent;
    state.currentGW = curEvent ? curEvent.id : 1;
    state.nextGW = nextEvent ? nextEvent.id : state.currentGW;

    if (state.teamId) {
      await loadUserTeam(state.teamId);
    }
  } catch (err) {
    state.error = `تعذر الاتصال ببيانات الفانتازي: ${err.message}`;
  } finally {
    state.loading = false;
    render();
  }
}

async function loadUserTeam(teamIdInput) {
  const cleanId = String(teamIdInput).trim().replace(/\D/g, '');
  if (!cleanId) return;

  state.loading = true;
  state.loadingMsg = `جاري جلب تشكيلتك الحقيقية (Team ID: ${cleanId})...`;
  state.error = null;
  render();

  try {
    const [entry, history, picksData, liveData] = await Promise.all([
      fplFetch(`entry/${cleanId}/`),
      fplFetch(`entry/${cleanId}/history/`),
      fplFetch(`entry/${cleanId}/event/${state.currentGW}/picks/`),
      fplFetch(`event/${state.currentGW}/live/`)
    ]);

    state.teamId = cleanId;
    localStorage.setItem('fpl_team_id', cleanId);
    state.entry = entry;
    state.history = history;
    state.picksData = picksData;
    state.liveData = liveData;

    state.liveById = {};
    (liveData.elements || []).forEach((el) => {
      state.liveById[el.id] = el;
    });

    // Init Transfer Planner from real squad
    resetPlanner();

    // Auto-select first classic mini-league if available
    const classicLeagues = (entry.leagues?.classic || []).filter((l) => l.league_type === 'x');
    if (classicLeagues.length > 0 && !state.selectedLeagueId) {
      state.selectedLeagueId = String(classicLeagues[0].id);
    }
  } catch (err) {
    state.error = `لم نتمكن من العثور على الفريق رقم (${cleanId}). تأكد من صحة الـ Team ID وحاول مجدداً.`;
  } finally {
    state.loading = false;
    render();
  }
}

function resetPlanner() {
  if (!state.picksData) return;
  state.plannerSquad = state.picksData.picks.map((p) => ({
    ...p,
    selling_price: state.playersById[p.element]?.now_cost || 0
  }));
  state.plannerBank = state.picksData.entry_history?.bank || 0;
  state.plannerOutId = null;
  state.plannerTransfersCount = 0;
}

async function loadLeague(leagueId) {
  if (!leagueId) return;
  state.selectedLeagueId = String(leagueId).trim();
  state.leagueLoading = true;
  state.rivalSpy = null;
  render();
  try {
    state.leagueData = await fplFetch(`leagues-classic/${state.selectedLeagueId}/standings/`);
  } catch (err) {
    alert(`تعذر تحميل الدوري رقم ${leagueId}: ${err.message}`);
  } finally {
    state.leagueLoading = false;
    render();
  }
}

async function spyOnRival(rivalEntryId, rivalTeamName, rivalManagerName) {
  state.rivalLoading = true;
  render();
  try {
    const rivalPicks = await fplFetch(`entry/${rivalEntryId}/event/${state.currentGW}/picks/`);
    state.rivalSpy = {
      id: rivalEntryId,
      teamName: rivalTeamName,
      managerName: rivalManagerName,
      picks: rivalPicks
    };
  } catch (err) {
    alert(`تعذر جلب تشكيلة المنافس: ${err.message}`);
  } finally {
    state.rivalLoading = false;
    render();
  }
}

// ---------------- UI Components ----------------
function renderFDRBadge(fixObj) {
  if (fixObj.blank) {
    return `<span class="fdr-blank inline-block px-1.5 py-0.5 rounded text-[10px] font-bold">BLANK</span>`;
  }
  if (fixObj.dgw) {
    const txt = fixObj.fixtures.map((f) => `${f.oppShort}(${f.isHome ? 'H' : 'A'})`).join(' + ');
    return `<span class="fdr-dgw inline-block px-1.5 py-0.5 rounded text-[10px] leading-tight">${txt}</span>`;
  }
  const f = fixObj.fixtures[0];
  return `<span class="fdr-${f.diff} inline-block px-1.5 py-0.5 rounded text-[10px] font-bold">${f.oppShort} (${f.isHome ? 'H' : 'A'})</span>`;
}

function renderStatusDot(pl) {
  if (pl.status === 'a') return '';
  if (pl.status === 'd') return `<span title="${pl.news || 'شكوك حول المشاركة'}" class="inline-block w-2.5 h-2.5 rounded-full bg-amber-400"></span>`;
  return `<span title="${pl.news || 'مصاب / موقوف'}" class="inline-block w-2.5 h-2.5 rounded-full bg-rose-500"></span>`;
}

// ---------------- TAB 1: SQUAD & RATER ----------------
function renderSquadTab() {
  if (!state.picksData) return renderConnectPrompt();

  const picks = state.picksData.picks;
  const rating = evaluateSquad(picks);
  const bank = formatPrice(state.picksData.entry_history?.bank || 0);
  const value = formatPrice(state.picksData.entry_history?.value || 0);

  const starters = picks.filter((p) => p.position <= 11);
  const bench = picks.filter((p) => p.position > 11).sort((a, b) => a.position - b.position);

  const rows = [1, 2, 3, 4].map((posType) =>
    starters.filter((p) => state.playersById[p.element]?.element_type === posType)
  );

  const renderPitchPlayer = (pick) => {
    const pl = state.playersById[pick.element];
    if (!pl) return '';
    const nextFix = getPlayerNextFixtures(pl.team, 1)[0];
    const score = calcPlayerScore(pl);
    const livePts = state.liveById[pl.id]?.stats?.total_points;

    return `
      <div class="player-card relative flex flex-col items-center w-[76px] sm:w-[96px] bg-slate-900/90 border ${pl.status !== 'a' ? 'border-rose-500/70' : 'border-slate-700/80'} rounded-xl p-1.5 text-center shadow-lg">
        ${pick.is_captain ? '<span class="absolute -top-2 -right-2 w-5 h-5 rounded-full bg-[#00ff87] text-slate-950 font-black text-[11px] flex items-center justify-center shadow">C</span>' : ''}
        ${pick.is_vice_captain ? '<span class="absolute -top-2 -right-2 w-5 h-5 rounded-full bg-slate-200 text-slate-950 font-black text-[11px] flex items-center justify-center shadow">V</span>' : ''}
        ${pl.status !== 'a' ? `<span class="absolute -top-2 -left-2 w-5 h-5 rounded-full ${pl.status === 'd' ? 'bg-amber-400 text-slate-950' : 'bg-rose-500 text-white'} font-black text-[11px] flex items-center justify-center" title="${pl.news}">!</span>` : ''}
        <div class="text-[10px] font-bold text-slate-400">${getTeamShort(pl.team)} • £${formatPrice(pl.now_cost)}</div>
        <div class="text-xs sm:text-sm font-extrabold text-white truncate w-full mt-0.5">${pl.web_name}</div>
        <div class="mt-1">${renderFDRBadge(nextFix)}</div>
        <div class="mt-1 flex items-center justify-between w-full px-1 text-[10px] text-slate-300 border-t border-slate-800 pt-1">
          <span>تقييم: <b class="${score >= 65 ? 'text-[#00ff87]' : score >= 45 ? 'text-amber-300' : 'text-rose-400'}">${score}</b></span>
          ${livePts != null ? `<span class="font-bold text-cyan-300">${livePts}ن</span>` : ''}
        </div>
      </div>
    `;
  };

  return `
    <div class="space-y-5">
      <!-- Top Rating Cards -->
      <div class="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div class="glass-card rounded-2xl p-5 flex items-center justify-between">
          <div>
            <div class="text-xs text-slate-400 font-semibold">التقييم العام للتشكيلة</div>
            <div class="text-4xl font-black mt-1 ${rating.total >= 75 ? 'text-[#00ff87]' : rating.total >= 55 ? 'text-amber-300' : 'text-rose-400'}">
              ${rating.total}<span class="text-lg text-slate-500">/100</span>
            </div>
            <div class="text-xs text-slate-400 mt-1">قيمة الفريق: £${value}m • البنك: <span class="text-[#00ff87] font-bold">£${bank}m</span></div>
          </div>
          <div class="w-16 h-16 rounded-2xl bg-gradient-to-br from-[#00ff87]/20 to-cyan-500/10 border border-[#00ff87]/30 flex items-center justify-center text-2xl font-black text-[#00ff87]">
            ${rating.total >= 80 ? 'A+' : rating.total >= 70 ? 'A' : rating.total >= 60 ? 'B' : 'C'}
          </div>
        </div>

        <div class="glass-card rounded-2xl p-5 lg:col-span-2 grid grid-cols-2 sm:grid-cols-4 gap-3">
          ${[
            { label: 'القوة الهجومية', val: rating.attack, color: 'bg-[#00ff87]' },
            { label: 'سهولة الجدول', val: rating.fdr, color: 'bg-cyan-400' },
            { label: 'الفورمة الحالية', val: rating.form, color: 'bg-amber-400' },
            { label: 'قوة الدكة', val: rating.bench, color: 'bg-purple-400' }
          ].map((m) => `
            <div class="bg-slate-900/70 rounded-xl p-3 border border-slate-800">
              <div class="text-xs text-slate-400">${m.label}</div>
              <div class="text-xl font-black mt-1">${m.val}%</div>
              <div class="w-full h-1.5 bg-slate-800 rounded-full mt-2 overflow-hidden">
                <div class="h-full ${m.color} rounded-full" style="width:${m.val}%"></div>
              </div>
            </div>
          `).join('')}
        </div>
      </div>

      <!-- Pitch + Weak Links -->
      <div class="grid grid-cols-1 xl:grid-cols-3 gap-5">
        <div class="xl:col-span-2 space-y-3">
          <div class="pitch-bg rounded-2xl p-3 sm:p-5 space-y-4">
            <div class="flex items-center justify-between text-xs text-emerald-100/90 font-bold">
              <span>التشكيلة الأساسية — الجولة ${state.currentGW}</span>
              <span>${state.entry?.name || ''}</span>
            </div>
            ${rows.map((row) => `
              <div class="flex items-center justify-center gap-2 sm:gap-4 flex-wrap">
                ${row.map(renderPitchPlayer).join('')}
              </div>
            `).join('')}
          </div>

          <!-- Bench -->
          <div class="glass-card rounded-2xl p-4">
            <div class="text-xs font-bold text-slate-400 mb-3">مقاعد البدلاء (الدكة)</div>
            <div class="flex items-center justify-around gap-2 flex-wrap">
              ${bench.map(renderPitchPlayer).join('')}
            </div>
          </div>
        </div>

        <!-- Weak Links Panel -->
        <div class="glass-card rounded-2xl p-5 flex flex-col justify-between space-y-4">
          <div>
            <h3 class="text-base font-extrabold text-white flex items-center gap-2">
              <span class="text-rose-400">⚠️</span> أضعف الحلقات في تشكيلتك
            </h3>
            <p class="text-xs text-slate-400 mt-1">أكثر 3 لاعبين ينصح بمراجعة بقائهم بناءً على الإصابات، الفورمة، وصعوبة الجولات الخمس القادمة.</p>

            <div class="mt-4 space-y-3">
              ${rating.weakLinks.map((w) => `
                <div class="bg-slate-900/80 border border-rose-500/25 rounded-xl p-3.5">
                  <div class="flex items-center justify-between">
                    <div>
                      <span class="font-extrabold text-white">${w.pl.web_name}</span>
                      <span class="text-xs text-slate-400 mr-1">(${getTeamShort(w.pl.team)} • £${formatPrice(w.pl.now_cost)}m)</span>
                    </div>
                    <span class="px-2 py-0.5 rounded-full bg-rose-500/20 text-rose-300 text-xs font-bold">تقييم ${w.score}</span>
                  </div>
                  <ul class="mt-2 space-y-1 text-xs text-slate-300 list-disc list-inside">
                    ${(w.reasons.length ? w.reasons : ['تقييم أقل نسبياً مقارنة ببقية التشكيلة']).map((r) => `<li>${r}</li>`).join('')}
                  </ul>
                  <button onclick="openPlannerForPlayer(${w.pl.id})" class="mt-3 w-full py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-[#00ff87] text-xs font-bold transition">
                    جرب استبداله في المحاكي ←
                  </button>
                </div>
              `).join('')}
            </div>
          </div>

          <div class="bg-slate-900/70 rounded-xl p-3 border border-slate-800 text-xs text-slate-400">
            البيانات مسحوبة مباشرة من سيرفر الفانتازي الرسمي للجولة <b class="text-white">${state.currentGW}</b>.
          </div>
        </div>
      </div>
    </div>
  `;
}

// ---------------- TAB 2: LIVE TRACKER & BPS ----------------
function renderLiveTab() {
  if (!state.picksData || !state.liveData) return renderConnectPrompt();
  const live = computeLiveSummary();
  if (!live) return '';

  const starters = live.enriched.filter((p) => p.position <= 11);
  const bench = live.enriched.filter((p) => p.position > 11).sort((a, b) => a.position - b.position);

  const renderRow = (p) => {
    const isActive = live.isBB || (p.position <= 11 && !p.subbedOut) || p.subbedIn;
    const mult = p.is_captain ? (state.picksData.active_chip === '3xc' ? 3 : 2) : 1;
    const shownPts = isActive ? p.totalWithProj * mult : p.totalWithProj;

    return `
      <tr class="border-b border-slate-800/80 ${p.subbedOut ? 'opacity-45 line-through' : ''} ${p.subbedIn ? 'bg-emerald-500/10' : ''}">
        <td class="py-3 px-3">
          <div class="flex items-center gap-2">
            <span class="px-1.5 py-0.5 rounded text-[10px] font-bold border ${POS_MAP[p.pl.element_type].color}">${POS_MAP[p.pl.element_type].short}</span>
            <div>
              <div class="font-bold text-sm text-white flex items-center gap-1.5">
                ${p.pl.web_name}
                ${p.is_captain ? '<span class="px-1.5 rounded bg-[#00ff87] text-slate-950 text-[10px] font-black">C</span>' : ''}
                ${p.is_vice_captain ? '<span class="px-1.5 rounded bg-slate-300 text-slate-950 text-[10px] font-black">V</span>' : ''}
                ${p.subbedIn ? '<span class="text-[10px] text-[#00ff87] font-bold">↑ دخل تلقائياً</span>' : ''}
                ${p.subbedOut ? '<span class="text-[10px] text-rose-400 font-bold">↓ خرج</span>' : ''}
              </div>
              <div class="text-[11px] text-slate-400">${getTeamShort(p.pl.team)} • ${p.started ? (p.finished ? 'انتهت' : 'جارية الآن') : 'لم تبدأ'}</div>
            </div>
          </div>
        </td>
        <td class="py-3 px-2 text-center text-xs font-semibold">${p.mins}'</td>
        <td class="py-3 px-2 text-center text-xs">
          ${p.live.goals_scored ? `⚽${p.live.goals_scored} ` : ''}
          ${p.live.assists ? `🅰️${p.live.assists} ` : ''}
          ${p.live.clean_sheets && p.pl.element_type <= 3 ? '🛡️ ' : ''}
          ${!p.live.goals_scored && !p.live.assists && !(p.live.clean_sheets && p.pl.element_type <= 3) ? '<span class="text-slate-600">-</span>' : ''}
        </td>
        <td class="py-3 px-2 text-center text-xs font-mono text-cyan-300">${p.live.bps || 0}</td>
        <td class="py-3 px-2 text-center text-xs">
          ${p.live.bonus > 0 ? `<span class="text-[#00ff87] font-bold">+${p.live.bonus}</span>` : p.projBonus > 0 ? `<span class="text-amber-300 font-bold">+${p.projBonus}*</span>` : '<span class="text-slate-600">0</span>'}
        </td>
        <td class="py-3 px-3 text-center font-black text-base ${isActive ? 'text-[#00ff87]' : 'text-slate-400'}">${shownPts}</td>
      </tr>
    `;
  };

  return `
    <div class="space-y-5">
      <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div class="glass-card rounded-2xl p-4">
          <div class="text-xs text-slate-400 flex items-center gap-1.5">
            <span class="w-2 h-2 rounded-full bg-[#00ff87] live-dot"></span> النقاط المباشرة (الصافي)
          </div>
          <div class="text-3xl font-black text-[#00ff87] mt-1">${live.liveTotal}</div>
          ${live.transferCost > 0 ? `<div class="text-[11px] text-rose-400">بعد خصم -${live.transferCost} انتقالات</div>` : '<div class="text-[11px] text-slate-400">شامل البونص المتوقع والتبديلات</div>'}
        </div>

        <div class="glass-card rounded-2xl p-4">
          <div class="text-xs text-slate-400">البونص المتوقع (BPS)</div>
          <div class="text-3xl font-black text-amber-300 mt-1">+${live.projBonusTotal}</div>
          <div class="text-[11px] text-slate-400">قبل إضافته رسمياً</div>
        </div>

        <div class="glass-card rounded-2xl p-4">
          <div class="text-xs text-slate-400">لعب / متبقي</div>
          <div class="text-3xl font-black text-white mt-1">${live.playedCount} <span class="text-lg text-slate-500">/ ${live.toPlayCount}</span></div>
          <div class="text-[11px] text-slate-400">من التشكيلة الفعالة</div>
        </div>

        <div class="glass-card rounded-2xl p-4 flex flex-col justify-between">
          <div class="text-xs text-slate-400">تحديث مباشر</div>
          <button onclick="loadUserTeam(state.teamId)" class="mt-2 py-2 px-3 rounded-xl bg-[#00ff87] hover:bg-emerald-300 text-slate-950 font-extrabold text-xs transition">
            🔄 تحديث النقاط الآن
          </button>
        </div>
      </div>

      ${live.autoSubsLog.length > 0 ? `
        <div class="bg-emerald-500/10 border border-emerald-500/30 rounded-2xl p-4 text-xs">
          <div class="font-extrabold text-[#00ff87] mb-1">🔄 التبديلات التلقائية المحتسبة (Autosubs):</div>
          ${live.autoSubsLog.map((s) => `<div class="text-slate-200">• دخول <b>${s.in}</b> بدلاً من <b>${s.out}</b> (لم يشارك)</div>`).join('')}
        </div>
      ` : ''}

      <div class="glass-card rounded-2xl overflow-hidden">
        <div class="p-4 border-b border-slate-800 flex items-center justify-between">
          <h3 class="font-extrabold text-sm">التشكيلة الأساسية — الجولة ${state.currentGW}</h3>
          <span class="text-[11px] text-slate-400">* تعني بونص متوقع من نظام BPS</span>
        </div>
        <div class="overflow-x-auto">
          <table class="w-full text-right">
            <thead class="bg-slate-900/80 text-[11px] text-slate-400">
              <tr>
                <th class="py-2.5 px-3">اللاعب</th>
                <th class="py-2.5 px-2 text-center">الدقائق</th>
                <th class="py-2.5 px-2 text-center">الأحداث</th>
                <th class="py-2.5 px-2 text-center">BPS</th>
                <th class="py-2.5 px-2 text-center">بونص</th>
                <th class="py-2.5 px-3 text-center">النقاط</th>
              </tr>
            </thead>
            <tbody>${starters.map(renderRow).join('')}</tbody>
          </table>
        </div>
      </div>

      <div class="glass-card rounded-2xl overflow-hidden">
        <div class="p-4 border-b border-slate-800">
          <h3 class="font-extrabold text-sm text-slate-300">مقاعد البدلاء (الدكة)</h3>
        </div>
        <div class="overflow-x-auto">
          <table class="w-full text-right">
            <tbody>${bench.map(renderRow).join('')}</tbody>
          </table>
        </div>
      </div>
    </div>
  `;
}

// ---------------- TAB 3: ADVISOR & CAPTAIN ----------------
function renderAdvisorTab() {
  if (!state.picksData) return renderConnectPrompt();

  const myIds = new Set(state.picksData.picks.map((p) => p.element));
  const starters = state.picksData.picks
    .filter((p) => p.position <= 11)
    .map((p) => state.playersById[p.element])
    .filter(Boolean);

  // Captain ranking based on next GW expected points + form + fixture
  const capCandidates = starters
    .map((pl) => {
      const next1 = getPlayerNextFixtures(pl.team, 1)[0];
      const ep = parseFloat(pl.ep_next) || 0;
      const form = parseFloat(pl.form) || 0;
      const own = parseFloat(pl.selected_by_percent) || 0;
      const fdrBonus = next1.blank ? -20 : next1.dgw ? 15 : (5 - next1.avgDiff) * 2.5;
      const capScore = ep * 4 + form * 2.5 + fdrBonus;
      return { pl, next1, capScore, own };
    })
    .sort((a, b) => b.capScore - a.capScore);

  const safeCap = capCandidates[0];
  const diffCap = capCandidates.find((c) => c.pl.id !== safeCap?.pl.id && c.own < 25) || capCandidates[1];

  // Transfer Suggestions for weakest links
  const rating = evaluateSquad(state.picksData.picks);
  const bank = state.picksData.entry_history?.bank || 0;

  const suggestions = rating.weakLinks.map((w) => {
    const maxBudget = w.pl.now_cost + bank;
    const replacements = state.bootstrap.elements
      .filter(
        (cand) =>
          cand.element_type === w.pl.element_type &&
          !myIds.has(cand.id) &&
          cand.status === 'a' &&
          cand.now_cost <= maxBudget &&
          cand.minutes > 0
      )
      .map((cand) => ({ cand, score: calcPlayerScore(cand), next3: getPlayerNextFixtures(cand.team, 3) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 3);

    return { weak: w, maxBudget, replacements };
  });

  return `
    <div class="space-y-6">
      <!-- Captaincy Section -->
      <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
        ${safeCap ? `
          <div class="glass-card rounded-2xl p-5 border-r-4 border-[#00ff87]">
            <div class="flex items-center justify-between">
              <span class="px-2.5 py-1 rounded-full bg-[#00ff87]/15 text-[#00ff87] text-xs font-extrabold">👑 الكابتن الأضمن للجولة ${state.nextGW}</span>
              <span class="text-xs text-slate-400">الملكية: ${safeCap.pl.selected_by_percent}%</span>
            </div>
            <div class="mt-3 flex items-center justify-between">
              <div>
                <div class="text-2xl font-black text-white">${safeCap.pl.web_name}</div>
                <div class="text-xs text-slate-400 mt-0.5">${getTeamName(safeCap.pl.team)} • فورمة ${safeCap.pl.form} • متوقع ${safeCap.pl.ep_next} ن</div>
              </div>
              <div class="text-left">
                <div class="text-[11px] text-slate-400 mb-1">المباراة القادمة</div>
                ${renderFDRBadge(safeCap.next1)}
              </div>
            </div>
          </div>
        ` : ''}

        ${diffCap ? `
          <div class="glass-card rounded-2xl p-5 border-r-4 border-cyan-400">
            <div class="flex items-center justify-between">
              <span class="px-2.5 py-1 rounded-full bg-cyan-400/15 text-cyan-300 text-xs font-extrabold">⚡ كابتن الريسك (Differential)</span>
              <span class="text-xs text-slate-400">الملكية: ${diffCap.pl.selected_by_percent}%</span>
            </div>
            <div class="mt-3 flex items-center justify-between">
              <div>
                <div class="text-2xl font-black text-white">${diffCap.pl.web_name}</div>
                <div class="text-xs text-slate-400 mt-0.5">${getTeamName(diffCap.pl.team)} • فورمة ${diffCap.pl.form} • متوقع ${diffCap.pl.ep_next} ن</div>
              </div>
              <div class="text-left">
                <div class="text-[11px] text-slate-400 mb-1">المباراة القادمة</div>
                ${renderFDRBadge(diffCap.next1)}
              </div>
            </div>
          </div>
        ` : ''}
      </div>

      <!-- Transfer Recommendations -->
      <div>
        <div class="flex items-center justify-between mb-3">
          <h3 class="text-base font-extrabold text-white">🎯 اقتراحات الانتقالات الذكية (حسب ميزانيتك £${formatPrice(bank)}m بالبنك)</h3>
        </div>
        <div class="space-y-4">
          ${suggestions.map((s) => `
            <div class="glass-card rounded-2xl p-4 sm:p-5">
              <div class="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-800">
                <div class="flex items-center gap-2">
                  <span class="px-2 py-0.5 rounded bg-rose-500/20 text-rose-300 text-xs font-bold">بيع مقترح</span>
                  <span class="font-extrabold text-white">${s.weak.pl.web_name}</span>
                  <span class="text-xs text-slate-400">(${getTeamShort(s.weak.pl.team)} • £${formatPrice(s.weak.pl.now_cost)}m)</span>
                </div>
                <div class="text-xs text-slate-400">الميزانية المتاحة للبديل: <b class="text-[#00ff87]">£${formatPrice(s.maxBudget)}m</b></div>
              </div>

              <div class="grid grid-cols-1 md:grid-cols-3 gap-3 mt-3">
                ${s.replacements.map((r) => `
                  <div class="bg-slate-900/80 border border-slate-800 hover:border-[#00ff87]/50 rounded-xl p-3 flex flex-col justify-between transition">
                    <div>
                      <div class="flex items-center justify-between">
                        <span class="font-extrabold text-white">${r.cand.web_name}</span>
                        <span class="text-xs font-bold text-[#00ff87]">£${formatPrice(r.cand.now_cost)}m</span>
                      </div>
                      <div class="text-[11px] text-slate-400 mt-0.5">${getTeamShort(r.cand.team)} • فورمة ${r.cand.form} • تقييم ${r.score}</div>
                      <div class="flex items-center gap-1 mt-2 flex-wrap">
                        ${r.next3.map(renderFDRBadge).join('')}
                      </div>
                    </div>
                    <button onclick="applySuggestedTransfer(${s.weak.pl.id}, ${r.cand.id})" class="mt-3 w-full py-1.5 rounded-lg bg-[#00ff87]/15 hover:bg-[#00ff87]/25 text-[#00ff87] text-xs font-bold transition">
                      تجربة في المحاكي
                    </button>
                  </div>
                `).join('')}
              </div>
            </div>
          `).join('')}
        </div>
      </div>
    </div>
  `;
}

// ---------------- TAB 4: TRANSFER PLANNER ----------------
function renderPlannerTab() {
  if (!state.picksData) return renderConnectPrompt();

  const currentRating = evaluateSquad(state.picksData.picks).total;
  const newRating = evaluateSquad(state.plannerSquad).total;
  const diffRating = newRating - currentRating;
  const outPlayer = state.plannerOutId ? state.playersById[state.plannerOutId] : null;
  const squadIds = new Set(state.plannerSquad.map((p) => p.element));

  let marketList = state.bootstrap.elements.filter((p) => !squadIds.has(p.id));
  if (outPlayer) {
    marketList = marketList.filter((p) => p.element_type === outPlayer.element_type);
  } else if (state.plannerPosFilter > 0) {
    marketList = marketList.filter((p) => p.element_type === state.plannerPosFilter);
  }
  if (state.plannerSearch.trim()) {
    const q = state.plannerSearch.trim().toLowerCase();
    marketList = marketList.filter(
      (p) =>
        p.web_name.toLowerCase().includes(q) ||
        p.first_name.toLowerCase().includes(q) ||
        p.second_name.toLowerCase().includes(q) ||
        getTeamShort(p.team).toLowerCase().includes(q)
    );
  }
  marketList = marketList
    .filter((p) => p.now_cost / 10 <= state.plannerMaxPrice)
    .sort((a, b) => parseFloat(b.form) - parseFloat(a.form))
    .slice(0, 30);

  return `
    <div class="space-y-4">
      <!-- Planner Top Bar -->
      <div class="glass-card rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div class="flex items-center gap-4 flex-wrap">
          <div>
            <div class="text-[11px] text-slate-400">البنك المتبقي</div>
            <div class="text-xl font-black ${state.plannerBank < 0 ? 'text-rose-400' : 'text-[#00ff87]'}">£${formatPrice(state.plannerBank)}m</div>
          </div>
          <div class="h-8 w-px bg-slate-800"></div>
          <div>
            <div class="text-[11px] text-slate-400">التقييم بعد التعديل</div>
            <div class="text-xl font-black text-white">
              ${newRating}
              ${diffRating !== 0 ? `<span class="text-xs font-bold ${diffRating > 0 ? 'text-[#00ff87]' : 'text-rose-400'}">(${diffRating > 0 ? '+' : ''}${diffRating})</span>` : ''}
            </div>
          </div>
          <div class="h-8 w-px bg-slate-800"></div>
          <div>
            <div class="text-[11px] text-slate-400">عدد الانتقالات</div>
            <div class="text-xl font-black text-cyan-300">${state.plannerTransfersCount}</div>
          </div>
        </div>
        <button onclick="resetPlanner(); render();" class="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-bold text-slate-200 transition">
          ↺ إعادة التشكيلة الأصلية
        </button>
      </div>

      <div class="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <!-- Left: Your Squad to sell -->
        <div class="glass-card rounded-2xl p-4">
          <h3 class="font-extrabold text-sm mb-3">1. اضغط على اللاعب الذي تريد بيعه من تشكيلتك:</h3>
          <div class="space-y-2 max-h-[540px] overflow-y-auto pl-1">
            ${state.plannerSquad.map((p) => {
              const pl = state.playersById[p.element];
              if (!pl) return '';
              const selected = state.plannerOutId === pl.id;
              return `
                <div onclick="selectPlannerOut(${pl.id})" class="cursor-pointer flex items-center justify-between p-2.5 rounded-xl border transition ${selected ? 'bg-rose-500/15 border-rose-500' : 'bg-slate-900/70 border-slate-800 hover:border-slate-600'}">
                  <div class="flex items-center gap-2.5">
                    <span class="px-1.5 py-0.5 rounded text-[10px] font-bold border ${POS_MAP[pl.element_type].color}">${POS_MAP[pl.element_type].short}</span>
                    <div>
                      <div class="font-bold text-sm text-white flex items-center gap-1.5">${pl.web_name} ${renderStatusDot(pl)}</div>
                      <div class="text-[11px] text-slate-400">${getTeamShort(pl.team)} • فورمة ${pl.form}</div>
                    </div>
                  </div>
                  <div class="text-left">
                    <div class="text-xs font-extrabold text-white">£${formatPrice(p.selling_price)}m</div>
                    <div class="text-[10px] ${selected ? 'text-rose-300 font-bold' : 'text-slate-500'}">${selected ? 'محدد للبيع ✓' : 'اضغط للاستبدال'}</div>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </div>

        <!-- Right: Market to buy -->
        <div class="glass-card rounded-2xl p-4">
          <h3 class="font-extrabold text-sm mb-3">
            ${outPlayer ? `2. اختر بديلاً لـ <span class="text-rose-400">${outPlayer.web_name}</span> (${POS_MAP[outPlayer.element_type].ar}):` : '2. تصفح سوق اللاعبين (اختر لاعباً للبيع أولاً):'}
          </h3>

          <div class="grid grid-cols-2 sm:grid-cols-3 gap-2 mb-3">
            <input type="text" value="${state.plannerSearch}" oninput="state.plannerSearch = this.value; render();" placeholder="ابحث بالاسم أو النادي..." class="col-span-2 sm:col-span-2 bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-[#00ff87]" />
            <select onchange="state.plannerMaxPrice = Number(this.value); render();" class="bg-slate-900 border border-slate-700 rounded-xl px-2 py-2 text-xs text-white">
              ${[16, 13, 10, 8, 6.5, 5].map((pr) => `<option value="${pr}" ${state.plannerMaxPrice === pr ? 'selected' : ''}>حتى £${pr}m</option>`).join('')}
            </select>
          </div>

          <div class="space-y-2 max-h-[480px] overflow-y-auto pl-1">
            ${marketList.map((cand) => {
              const canAfford = outPlayer ? state.plannerBank + (state.plannerSquad.find((x) => x.element === outPlayer.id)?.selling_price || 0) >= cand.now_cost : true;
              const next3 = getPlayerNextFixtures(cand.team, 3);
              return `
                <div class="flex items-center justify-between p-2.5 rounded-xl bg-slate-900/70 border border-slate-800">
                  <div>
                    <div class="flex items-center gap-1.5">
                      <span class="px-1.5 py-0.5 rounded text-[10px] font-bold border ${POS_MAP[cand.element_type].color}">${POS_MAP[cand.element_type].short}</span>
                      <span class="font-bold text-sm text-white">${cand.web_name}</span>
                      <span class="text-[11px] text-slate-400">${getTeamShort(cand.team)}</span>
                    </div>
                    <div class="flex items-center gap-1 mt-1.5">${next3.map(renderFDRBadge).join('')}</div>
                  </div>
                  <div class="text-left flex flex-col items-end gap-1">
                    <span class="text-xs font-extrabold text-[#00ff87]">£${formatPrice(cand.now_cost)}m</span>
                    <button ${!outPlayer ? 'disabled' : ''} onclick="executePlannerSwap(${cand.id})" class="px-3 py-1 rounded-lg text-[11px] font-bold transition ${!outPlayer ? 'bg-slate-800 text-slate-500 cursor-not-allowed' : canAfford ? 'bg-[#00ff87] text-slate-950 hover:bg-emerald-300' : 'bg-rose-500/20 text-rose-300'}">
                      ${!outPlayer ? 'اختر مباعاً' : canAfford ? 'شراء +' : 'فوق الميزانية'}
                    </button>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      </div>
    </div>
  `;
}

// ---------------- TAB 5: FIXTURE TICKER (FDR) ----------------
function renderFixturesTab() {
  const startGW = state.nextGW || state.currentGW;
  const gws = [];
  for (let i = 0; i < state.fdrWeeks && startGW + i <= 38; i++) gws.push(startGW + i);

  const teamRows = state.bootstrap.teams
    .map((t) => {
      const fixes = getPlayerNextFixtures(t.id, gws.length, startGW);
      const avg = fixes.reduce((s, x) => s + x.avgDiff, 0) / (fixes.length || 1);
      return { team: t, fixes, avg };
    })
    .sort((a, b) => a.avg - b.avg);

  return `
    <div class="space-y-4">
      <div class="glass-card rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 class="font-extrabold text-base text-white">📅 جدول صعوبة المباريات (FDR Ticker)</h3>
          <p class="text-xs text-slate-400">مرتب تلقائياً من الأسهل للأصعب للجولات القادمة (الأخضر = سهل، الأحمر = صعب)</p>
        </div>
        <div class="flex items-center gap-2">
          ${[4, 6, 8].map((n) => `
            <button onclick="state.fdrWeeks = ${n}; render();" class="px-3 py-1.5 rounded-xl text-xs font-bold transition ${state.fdrWeeks === n ? 'bg-[#00ff87] text-slate-950' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'}">
              ${n} جولات
            </button>
          `).join('')}
        </div>
      </div>

      <div class="glass-card rounded-2xl overflow-hidden">
        <div class="overflow-x-auto">
          <table class="w-full text-right text-xs">
            <thead class="bg-slate-900 text-slate-400">
              <tr>
                <th class="py-3 px-3 sticky right-0 bg-slate-900 z-10">الفريق</th>
                <th class="py-3 px-2 text-center">المعدل</th>
                ${gws.map((gw) => `<th class="py-3 px-2 text-center">GW${gw}</th>`).join('')}
              </tr>
            </thead>
            <tbody>
              ${teamRows.map((row) => `
                <tr class="border-b border-slate-800/70 hover:bg-slate-800/30">
                  <td class="py-2.5 px-3 font-extrabold text-white sticky right-0 bg-[#111827] whitespace-nowrap">${row.team.name}</td>
                  <td class="py-2.5 px-2 text-center font-black ${row.avg <= 2.6 ? 'text-[#00ff87]' : row.avg >= 3.4 ? 'text-rose-400' : 'text-slate-300'}">${row.avg.toFixed(2)}</td>
                  ${row.fixes.map((fx) => `<td class="py-2 px-1.5 text-center whitespace-nowrap">${renderFDRBadge(fx)}</td>`).join('')}
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;
}

// ---------------- TAB 6: PRICE WATCH & DIFFERENTIALS ----------------
function renderMarketTab() {
  const all = state.bootstrap.elements;
  const myIds = new Set((state.picksData?.picks || []).map((p) => p.element));

  const risers = [...all]
    .map((p) => ({ p, net: (p.transfers_in_event || 0) - (p.transfers_out_event || 0) }))
    .sort((a, b) => b.net - a.net)
    .slice(0, 12);

  const fallers = [...all]
    .map((p) => ({ p, net: (p.transfers_in_event || 0) - (p.transfers_out_event || 0) }))
    .sort((a, b) => a.net - b.net)
    .slice(0, 12);

  const myAtRisk = fallers.filter((x) => myIds.has(x.p.id));

  const diffs = all
    .filter(
      (p) =>
        p.status === 'a' &&
        parseFloat(p.selected_by_percent) <= state.diffMaxOwn &&
        p.now_cost / 10 <= state.diffMaxPrice &&
        (state.diffPos === 0 || p.element_type === state.diffPos) &&
        p.minutes > 60
    )
    .map((p) => ({ p, score: calcPlayerScore(p), next3: getPlayerNextFixtures(p.team, 3) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 20);

  return `
    <div class="space-y-4">
      <div class="flex items-center gap-2">
        <button onclick="state.marketSubTab='prices'; render();" class="px-4 py-2 rounded-xl text-xs font-extrabold transition ${state.marketSubTab === 'prices' ? 'bg-[#00ff87] text-slate-950' : 'bg-slate-800 text-slate-300'}">
          📈 رادار تغيّر الأسعار
        </button>
        <button onclick="state.marketSubTab='differentials'; render();" class="px-4 py-2 rounded-xl text-xs font-extrabold transition ${state.marketSubTab === 'differentials' ? 'bg-[#00ff87] text-slate-950' : 'bg-slate-800 text-slate-300'}">
          💎 كشّاف الجواهر (Differentials)
        </button>
      </div>

      ${state.marketSubTab === 'prices' ? `
        ${myAtRisk.length > 0 ? `
          <div class="bg-rose-500/10 border border-rose-500/30 rounded-2xl p-4 text-xs">
            <div class="font-extrabold text-rose-300">🚨 تنبيه: لاعبون في تشكيلتك يتعرضون لبيع مكثف (خطر نزول السعر):</div>
            <div class="mt-1.5 flex flex-wrap gap-2">
              ${myAtRisk.map((x) => `<span class="px-2.5 py-1 rounded-lg bg-rose-500/20 text-white font-bold">${x.p.web_name} (${x.net.toLocaleString()})</span>`).join('')}
            </div>
          </div>
        ` : ''}

        <div class="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div class="glass-card rounded-2xl p-4">
            <h3 class="font-extrabold text-sm text-[#00ff87] mb-3">🚀 الأكثر شراءً هذه الجولة (مرشحون للصعود)</h3>
            <div class="space-y-2">
              ${risers.map(({ p, net }) => `
                <div class="flex items-center justify-between p-2.5 rounded-xl bg-slate-900/70 border border-slate-800 text-xs">
                  <div>
                    <span class="font-extrabold text-white">${p.web_name}</span>
                    <span class="text-slate-400 mr-1">${getTeamShort(p.team)} • £${formatPrice(p.now_cost)}m</span>
                  </div>
                  <span class="font-mono font-bold text-[#00ff87]">+${net.toLocaleString()}</span>
                </div>
              `).join('')}
            </div>
          </div>

          <div class="glass-card rounded-2xl p-4">
            <h3 class="font-extrabold text-sm text-rose-400 mb-3">📉 الأكثر بيعاً هذه الجولة (مرشحون للهبوط)</h3>
            <div class="space-y-2">
              ${fallers.map(({ p, net }) => `
                <div class="flex items-center justify-between p-2.5 rounded-xl bg-slate-900/70 border ${myIds.has(p.id) ? 'border-rose-500/60' : 'border-slate-800'} text-xs">
                  <div>
                    <span class="font-extrabold text-white">${p.web_name}</span>
                    <span class="text-slate-400 mr-1">${getTeamShort(p.team)} • £${formatPrice(p.now_cost)}m</span>
                    ${myIds.has(p.id) ? '<span class="px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300 text-[10px]">بتشكيلتك</span>' : ''}
                  </div>
                  <span class="font-mono font-bold text-rose-400">${net.toLocaleString()}</span>
                </div>
              `).join('')}
            </div>
          </div>
        </div>
      ` : `
        <div class="glass-card rounded-2xl p-4 flex flex-wrap items-center gap-3 text-xs">
          <div>
            <label class="text-slate-400 block mb-1">أقصى نسبة ملكية</label>
            <select onchange="state.diffMaxOwn=Number(this.value); render();" class="bg-slate-900 border border-slate-700 rounded-lg px-3 py-1.5 text-white">
              ${[5, 10, 15, 20].map((v) => `<option value="${v}" ${state.diffMaxOwn === v ? 'selected' : ''}>أقل من ${v}%</option>`).join('')}
            </select>
          </div>
          <div>
            <label class="text-slate-400 block mb-1">المركز</label>
            <select onchange="state.diffPos=Number(this.value); render();" class="bg-slate-900 border border-slate-700 rounded-lg px-3 py-1.5 text-white">
              <option value="0" ${state.diffPos === 0 ? 'selected' : ''}>الكل</option>
              <option value="1" ${state.diffPos === 1 ? 'selected' : ''}>حراس</option>
              <option value="2" ${state.diffPos === 2 ? 'selected' : ''}>دفاع</option>
              <option value="3" ${state.diffPos === 3 ? 'selected' : ''}>وسط</option>
              <option value="4" ${state.diffPos === 4 ? 'selected' : ''}>هجوم</option>
            </select>
          </div>
          <div>
            <label class="text-slate-400 block mb-1">أقصى سعر</label>
            <select onchange="state.diffMaxPrice=Number(this.value); render();" class="bg-slate-900 border border-slate-700 rounded-lg px-3 py-1.5 text-white">
              ${[15, 10, 8, 6.5, 5.5].map((v) => `<option value="${v}" ${state.diffMaxPrice === v ? 'selected' : ''}>حتى £${v}m</option>`).join('')}
            </select>
          </div>
        </div>

        <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          ${diffs.map(({ p, score, next3 }) => `
            <div class="glass-card rounded-2xl p-4 flex flex-col justify-between">
              <div class="flex items-start justify-between">
                <div>
                  <div class="flex items-center gap-1.5">
                    <span class="px-1.5 py-0.5 rounded text-[10px] font-bold border ${POS_MAP[p.element_type].color}">${POS_MAP[p.element_type].short}</span>
                    <span class="font-extrabold text-white">${p.web_name}</span>
                  </div>
                  <div class="text-[11px] text-slate-400 mt-0.5">${getTeamName(p.team)} • ملكية <b class="text-cyan-300">${p.selected_by_percent}%</b></div>
                </div>
                <div class="text-left">
                  <div class="text-sm font-black text-[#00ff87]">£${formatPrice(p.now_cost)}m</div>
                  <div class="text-[10px] text-slate-400">تقييم ${score}</div>
                </div>
              </div>
              <div class="grid grid-cols-3 gap-2 my-3 text-center bg-slate-900/70 rounded-xl p-2 text-[11px]">
                <div><div class="text-slate-400">فورمة</div><div class="font-bold text-white">${p.form}</div></div>
                <div><div class="text-slate-400">xGI/90</div><div class="font-bold text-cyan-300">${p.expected_goal_involvements_per_90}</div></div>
                <div><div class="text-slate-400">النقاط</div><div class="font-bold text-[#00ff87]">${p.total_points}</div></div>
              </div>
              <div class="flex items-center gap-1 flex-wrap">${next3.map(renderFDRBadge).join('')}</div>
            </div>
          `).join('')}
        </div>
      `}
    </div>
  `;
}

// ---------------- TAB 7: MINI-LEAGUE & RIVAL SPY ----------------
function renderLeagueTab() {
  if (!state.entry) return renderConnectPrompt();

  const userLeagues = (state.entry.leagues?.classic || []).filter((l) => l.league_type === 'x');
  const standings = state.leagueData?.standings?.results || [];

  let rivalComparisonHtml = '';
  if (state.rivalSpy && state.picksData) {
    const myStarters = new Set(state.picksData.picks.filter((p) => p.position <= 11).map((p) => p.element));
    const rivalStarters = new Set(state.rivalSpy.picks.picks.filter((p) => p.position <= 11).map((p) => p.element));

    const shared = [...myStarters].filter((id) => rivalStarters.has(id));
    const onlyMe = [...myStarters].filter((id) => !rivalStarters.has(id));
    const onlyRival = [...rivalStarters].filter((id) => !myStarters.has(id));

    const myCap = state.picksData.picks.find((p) => p.is_captain);
    const rivalCap = state.rivalSpy.picks.picks.find((p) => p.is_captain);

    const pill = (id, color) => {
      const pl = state.playersById[id];
      const pts = state.liveById[id]?.stats?.total_points ?? '-';
      return `<span class="px-2.5 py-1 rounded-lg ${color} text-xs font-bold inline-flex items-center gap-1.5">${pl?.web_name || id} <span class="opacity-75">(${pts}ن)</span></span>`;
    };

    rivalComparisonHtml = `
      <div class="glass-card rounded-2xl p-5 border border-cyan-400/40 space-y-4">
        <div class="flex items-center justify-between flex-wrap gap-2">
          <div>
            <span class="text-xs text-cyan-300 font-bold">🕵️‍♂️ مقارنة مباشرة 1 ضد 1 (Rival Spy)</span>
            <h3 class="text-lg font-black text-white">${state.entry.name} 🆚 ${state.rivalSpy.teamName}</h3>
          </div>
          <button onclick="state.rivalSpy=null; render();" class="px-3 py-1 rounded-lg bg-slate-800 text-xs text-slate-300">إغلاق</button>
        </div>

        <div class="grid grid-cols-2 gap-3 text-xs bg-slate-900/70 rounded-xl p-3">
          <div>كابتن فريقك: <b class="text-[#00ff87]">${state.playersById[myCap?.element]?.web_name || '-'}</b></div>
          <div>كابتن المنافس: <b class="text-rose-400">${state.playersById[rivalCap?.element]?.web_name || '-'}</b></div>
        </div>

        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div class="bg-emerald-500/5 border border-emerald-500/25 rounded-xl p-3.5">
            <div class="text-xs font-extrabold text-[#00ff87] mb-2">أوراقك الرابحة (عندك فقط — ${onlyMe.length})</div>
            <div class="flex flex-wrap gap-1.5">${onlyMe.map((id) => pill(id, 'bg-emerald-500/20 text-emerald-200')).join('')}</div>
          </div>
          <div class="bg-rose-500/5 border border-rose-500/25 rounded-xl p-3.5">
            <div class="text-xs font-extrabold text-rose-400 mb-2">تهديدات المنافس (عنده فقط — ${onlyRival.length})</div>
            <div class="flex flex-wrap gap-1.5">${onlyRival.map((id) => pill(id, 'bg-rose-500/20 text-rose-200')).join('')}</div>
          </div>
        </div>

        <div class="text-xs text-slate-400">
          اللاعبون المشتركون بينكما (${shared.length}): ${shared.map((id) => state.playersById[id]?.web_name).join('، ')}
        </div>
      </div>
    `;
  }

  return `
    <div class="space-y-4">
      <div class="glass-card rounded-2xl p-4 flex flex-wrap items-end gap-3">
        ${userLeagues.length > 0 ? `
          <div class="flex-1 min-w-[200px]">
            <label class="text-xs text-slate-400 block mb-1">اختر من دورياتك الخاصة:</label>
            <select onchange="loadLeague(this.value)" class="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white">
              <option value="">-- اختر دوري --</option>
              ${userLeagues.map((l) => `<option value="${l.id}" ${String(l.id) === String(state.selectedLeagueId) ? 'selected' : ''}>${l.name} (مركزك: ${l.entry_rank})</option>`).join('')}
            </select>
          </div>
        ` : ''}
        <div class="flex items-end gap-2">
          <div>
            <label class="text-xs text-slate-400 block mb-1">أو أدخل رقم الدوري (League ID):</label>
            <input id="manualLeagueInput" type="number" value="${state.selectedLeagueId}" placeholder="مثال: 123456" class="bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white w-36" />
          </div>
          <button onclick="loadLeague(document.getElementById('manualLeagueInput').value)" class="px-4 py-2 rounded-xl bg-[#00ff87] text-slate-950 font-extrabold text-xs">
            عرض الترتيب
          </button>
        </div>
      </div>

      ${state.rivalLoading ? `<div class="glass-card rounded-2xl p-6 text-center text-xs text-cyan-300">جاري سحب تشكيلة المنافس...</div>` : rivalComparisonHtml}

      ${state.leagueLoading ? `
        <div class="glass-card rounded-2xl p-8 text-center text-sm text-slate-300">جاري تحميل جدول الدوري...</div>
      ` : standings.length > 0 ? `
        <div class="glass-card rounded-2xl overflow-hidden">
          <div class="p-4 border-b border-slate-800 flex items-center justify-between">
            <h3 class="font-extrabold text-sm text-white">🏆 ${state.leagueData.league.name}</h3>
            <span class="text-xs text-slate-400">اضغط "تجسس 1v1" لمقارنة تشكيلتك بأي منافس</span>
          </div>
          <div class="overflow-x-auto">
            <table class="w-full text-right text-xs">
              <thead class="bg-slate-900 text-slate-400">
                <tr>
                  <th class="py-2.5 px-3">#</th>
                  <th class="py-2.5 px-3">الفريق / المدرب</th>
                  <th class="py-2.5 px-2 text-center">الجولة</th>
                  <th class="py-2.5 px-2 text-center">المجموع</th>
                  <th class="py-2.5 px-3 text-center">مقارنة</th>
                </tr>
              </thead>
              <tbody>
                ${standings.map((r) => {
                  const isMe = String(r.entry) === String(state.teamId);
                  return `
                    <tr class="border-b border-slate-800/70 ${isMe ? 'bg-[#00ff87]/10' : ''}">
                      <td class="py-2.5 px-3 font-black">${r.rank}</td>
                      <td class="py-2.5 px-3">
                        <div class="font-bold text-white">${r.entry_name} ${isMe ? '<span class="text-[#00ff87] text-[10px]">(أنت)</span>' : ''}</div>
                        <div class="text-[11px] text-slate-400">${r.player_name}</div>
                      </td>
                      <td class="py-2.5 px-2 text-center font-bold text-cyan-300">${r.event_total}</td>
                      <td class="py-2.5 px-2 text-center font-black text-white">${r.total}</td>
                      <td class="py-2.5 px-3 text-center">
                        ${!isMe ? `<button onclick="spyOnRival(${r.entry}, '${r.entry_name.replace(/'/g, '')}', '${r.player_name.replace(/'/g, '')}')" class="px-2.5 py-1 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/30 text-cyan-300 font-bold">🕵️‍♂️ 1v1</button>` : '-'}
                      </td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
        </div>
      ` : `
        <div class="glass-card rounded-2xl p-8 text-center text-xs text-slate-400">
          اختر أحد دورياتك من القائمة أعلاه أو أدخل رقم الدوري لعرض الترتيب ومقارنة المنافسين.
        </div>
      `}
    </div>
  `;
}

// ---------------- TAB 8: CHIP ADVISOR ----------------
function renderChipsTab() {
  const usedChips = (state.history?.chips || []).map((c) => c);
  const usedNames = new Set(usedChips.map((c) => c.name));

  // Scan future fixtures for Double & Blank Gameweeks automatically
  const dgwList = [];
  const bgwList = [];
  for (let gw = state.nextGW; gw <= 38; gw++) {
    const gwFixes = state.fixtures.filter((f) => f.event === gw);
    const counts = {};
    state.bootstrap.teams.forEach((t) => (counts[t.id] = 0));
    gwFixes.forEach((f) => {
      counts[f.team_h] = (counts[f.team_h] || 0) + 1;
      counts[f.team_a] = (counts[f.team_a] || 0) + 1;
    });
    const dgwTeams = Object.entries(counts).filter(([, c]) => c >= 2).map(([id]) => getTeamShort(Number(id)));
    const bgwTeams = Object.entries(counts).filter(([, c]) => c === 0).map(([id]) => getTeamShort(Number(id)));
    if (dgwTeams.length > 0) dgwList.push({ gw, teams: dgwTeams });
    if (bgwTeams.length > 0) bgwList.push({ gw, teams: bgwTeams });
  }

  return `
    <div class="space-y-5">
      <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        ${Object.entries(CHIP_NAMES).map(([key, info]) => {
          const usedEntry = usedChips.find((c) => c.name === key);
          return `
            <div class="glass-card rounded-2xl p-4 border ${usedEntry ? 'border-slate-800 opacity-60' : 'border-[#00ff87]/35'}">
              <div class="flex items-center justify-between">
                <span class="text-2xl">${info.icon}</span>
                <span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${usedEntry ? 'bg-slate-800 text-slate-400' : 'bg-[#00ff87]/20 text-[#00ff87]'}">
                  ${usedEntry ? `استخدمت في GW${usedEntry.event}` : 'متاحة للتفعيل ✓'}
                </span>
              </div>
              <div class="font-extrabold text-sm text-white mt-2">${info.ar}</div>
              <div class="text-[11px] text-slate-400 mt-1">${info.desc}</div>
            </div>
          `;
        }).join('')}
      </div>

      <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div class="glass-card rounded-2xl p-5">
          <h3 class="font-extrabold text-sm text-[#00ff87] mb-2">🔥 الجولات المزدوجة المكتشفة (Double Gameweeks)</h3>
          <p class="text-xs text-slate-400 mb-3">أفضل توقيت لتفعيل <b>Triple Captain</b> أو <b>Bench Boost</b>.</p>
          ${dgwList.length > 0 ? `
            <div class="space-y-2">
              ${dgwList.map((d) => `
                <div class="bg-slate-900/80 border border-[#00ff87]/25 rounded-xl p-3 text-xs">
                  <div class="font-black text-[#00ff87]">الجولة ${d.gw} (DGW)</div>
                  <div class="text-slate-300 mt-1">الفرق التي تلعب مباراتين: <b>${d.teams.join('، ')}</b></div>
                </div>
              `).join('')}
            </div>
          ` : `<div class="text-xs text-slate-400 bg-slate-900/60 rounded-xl p-4">لا توجد جولات مزدوجة معلنة رسمياً في الجدول الحالي بعد. سيظهر التنبيه تلقائياً فور إعلانها من الدوري الإنكليزي.</div>`}
        </div>

        <div class="glass-card rounded-2xl p-5">
          <h3 class="font-extrabold text-sm text-amber-300 mb-2">⚠️ الجولات الفارغة المكتشفة (Blank Gameweeks)</h3>
          <p class="text-xs text-slate-400 mb-3">أفضل توقيت للتفكير بخاصية <b>Free Hit</b> لتجنب نقص اللاعبين.</p>
          ${bgwList.length > 0 ? `
            <div class="space-y-2">
              ${bgwList.map((b) => `
                <div class="bg-slate-900/80 border border-amber-400/25 rounded-xl p-3 text-xs">
                  <div class="font-black text-amber-300">الجولة ${b.gw} (BGW)</div>
                  <div class="text-slate-300 mt-1">الفرق الغائبة: <b>${b.teams.join('، ')}</b></div>
                </div>
              `).join('')}
            </div>
          ` : `<div class="text-xs text-slate-400 bg-slate-900/60 rounded-xl p-4">جميع الفرق لديها مباريات مجدولة حالياً بدون جولات فارغة معلنة.</div>`}
        </div>
      </div>
    </div>
  `;
}

// ---------------- Connect Team ID Prompt ----------------
function renderConnectPrompt() {
  return `
    <div class="max-w-lg mx-auto glass-card rounded-3xl p-6 sm:p-8 text-center space-y-5 mt-6">
      <div class="w-16 h-16 mx-auto rounded-2xl bg-[#00ff87]/15 border border-[#00ff87]/30 flex items-center justify-center text-3xl">⚽</div>
      <div>
        <h2 class="text-xl font-black text-white">اربط تشكيلتك الحقيقية الآن</h2>
        <p class="text-xs text-slate-400 mt-1.5 leading-relaxed">
          أدخل رقم فريقك (Team ID) فقط — بدون إيميل أو كلمة سر — ليسحب التطبيق تشكيلتك، نقاطك المباشرة، وميزانيتك من موقع الفانتازي الرسمي.
        </p>
      </div>
      <div class="flex gap-2">
        <input id="teamIdConnectInput" type="number" placeholder="أدخل Team ID (مثال: 123456)" class="flex-1 bg-slate-900 border border-slate-700 rounded-xl px-4 py-3 text-sm text-white focus:outline-none focus:border-[#00ff87]" />
        <button onclick="loadUserTeam(document.getElementById('teamIdConnectInput').value)" class="px-5 py-3 rounded-xl bg-[#00ff87] hover:bg-emerald-300 text-slate-950 font-black text-sm transition">
          دخول
        </button>
      </div>
      <div class="bg-slate-900/80 border border-slate-800 rounded-2xl p-4 text-right text-xs text-slate-300 space-y-1.5">
        <div class="font-extrabold text-[#00ff87]">كيف أجد رقم فريقي (Team ID)؟</div>
        <div>1. افتح موقع الفانتازي الرسمي وسجّل دخولك.</div>
        <div>2. اضغط على تبويب <b>Points (النقاط)</b>.</div>
        <div>3. انظر للرابط بالأعلى: <code class="text-cyan-300 dir-ltr">.../entry/<b class="text-[#00ff87]">123456</b>/event/...</code></div>
        <div>4. الرقم الموجود بعد كلمة <b>entry/</b> هو رقم فريقك!</div>
      </div>
    </div>
  `;
}

// ---------------- Interactive Actions ----------------
window.selectPlannerOut = function (playerId) {
  state.plannerOutId = state.plannerOutId === playerId ? null : playerId;
  render();
};

window.executePlannerSwap = function (inPlayerId) {
  if (!state.plannerOutId) return;
  const idx = state.plannerSquad.findIndex((p) => p.element === state.plannerOutId);
  if (idx === -1) return;

  const outSlot = state.plannerSquad[idx];
  const inPl = state.playersById[inPlayerId];
  if (!inPl) return;

  state.plannerBank = state.plannerBank + outSlot.selling_price - inPl.now_cost;
  state.plannerSquad[idx] = {
    ...outSlot,
    element: inPl.id,
    selling_price: inPl.now_cost
  };
  state.plannerTransfersCount += 1;
  state.plannerOutId = null;
  render();
};

window.openPlannerForPlayer = function (playerId) {
  state.plannerOutId = playerId;
  state.activeTab = 'planner';
  render();
};

window.applySuggestedTransfer = function (outId, inId) {
  state.plannerOutId = outId;
  executePlannerSwap(inId);
  state.activeTab = 'planner';
  render();
};

window.setTab = function (tab) {
  state.activeTab = tab;
  if (tab === 'league' && state.selectedLeagueId && !state.leagueData) {
    loadLeague(state.selectedLeagueId);
  } else {
    render();
  }
};

window.changeTeamId = function () {
  const val = prompt('أدخل رقم الفريق الجديد (Team ID):', state.teamId || '');
  if (val && val.trim()) {
    loadUserTeam(val.trim());
  }
};

// ---------------- Main Render ----------------
const NAV_ITEMS = [
  { id: 'squad', label: 'التشكيلة والتقييم', icon: '🏟️' },
  { id: 'live', label: 'المباشر والبونص', icon: '⚡' },
  { id: 'advisor', label: 'المستشار والكابتن', icon: '🎯' },
  { id: 'planner', label: 'محاكي الانتقالات', icon: '🔄' },
  { id: 'fixtures', label: 'صعوبة المباريات', icon: '📅' },
  { id: 'market', label: 'الأسعار والجواهر', icon: '💎' },
  { id: 'league', label: 'الدوري والمنافسين', icon: '🏆' },
  { id: 'chips', label: 'مستشار الخواص', icon: '🃏' }
];

function render() {
  const root = document.getElementById('app');

  if (state.loading) {
    root.innerHTML = `
      <div class="min-h-screen flex flex-col items-center justify-center p-6 text-center space-y-4">
        <div class="w-14 h-14 rounded-2xl bg-[#00ff87]/20 border border-[#00ff87] flex items-center justify-center text-2xl animate-pulse">⚽</div>
        <div class="text-base font-extrabold text-white">${state.loadingMsg}</div>
        <div class="text-xs text-slate-400">بيانات حية 100% من واجهة الدوري الإنكليزي الرسمية</div>
      </div>
    `;
    return;
  }

  let contentHtml = '';
  if (state.error && !state.bootstrap) {
    contentHtml = `
      <div class="max-w-lg mx-auto glass-card rounded-2xl p-6 text-center space-y-3 mt-10 border border-rose-500/40">
        <div class="text-3xl">⚠️</div>
        <div class="font-bold text-rose-300">${state.error}</div>
        <button onclick="initApp()" class="px-5 py-2 rounded-xl bg-[#00ff87] text-slate-950 font-bold text-xs">إعادة المحاولة</button>
      </div>
    `;
  } else {
    switch (state.activeTab) {
      case 'squad': contentHtml = renderSquadTab(); break;
      case 'live': contentHtml = renderLiveTab(); break;
      case 'advisor': contentHtml = renderAdvisorTab(); break;
      case 'planner': contentHtml = renderPlannerTab(); break;
      case 'fixtures': contentHtml = renderFixturesTab(); break;
      case 'market': contentHtml = renderMarketTab(); break;
      case 'league': contentHtml = renderLeagueTab(); break;
      case 'chips': contentHtml = renderChipsTab(); break;
    }
  }

  root.innerHTML = `
    <div class="flex min-h-screen">
      <!-- Desktop Sidebar -->
      <aside class="hidden lg:flex flex-col w-64 bg-[#0f172a] border-l border-slate-800/80 p-4 sticky top-0 h-screen">
        <div class="flex items-center gap-3 px-2 pb-5 border-b border-slate-800">
          <div class="w-10 h-10 rounded-xl bg-gradient-to-br from-[#38003c] to-slate-900 border border-[#00ff87]/40 flex items-center justify-center font-black text-[#00ff87]">FPL</div>
          <div>
            <div class="font-black text-white text-base leading-tight">فانتازي برو</div>
            <div class="text-[11px] text-[#00ff87] font-bold">الجولة ${state.currentGW} • مباشر</div>
          </div>
        </div>

        <nav class="mt-4 space-y-1 flex-1">
          ${NAV_ITEMS.map((item) => `
            <button onclick="setTab('${item.id}')" class="nav-item ${state.activeTab === item.id ? 'active' : 'text-slate-300 hover:bg-slate-800/50'} w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-bold transition text-right">
              <span>${item.icon}</span>
              <span>${item.label}</span>
            </button>
          `).join('')}
        </nav>

        <div class="pt-4 border-t border-slate-800 space-y-2">
          ${state.entry ? `
            <div class="bg-slate-900/90 rounded-xl p-3 text-xs">
              <div class="font-extrabold text-white truncate">${state.entry.name}</div>
              <div class="text-[11px] text-slate-400 mt-0.5">الترتيب العام: <b class="text-[#00ff87]">${(state.entry.summary_overall_rank || 0).toLocaleString()}</b></div>
            </div>
          ` : ''}
          <button onclick="changeTeamId()" class="w-full py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-bold text-slate-200 transition">
            ${state.teamId ? `تغيير الفريق (#${state.teamId})` : 'ربط رقم الفريق (Team ID)'}
          </button>
        </div>
      </aside>

      <!-- Main Area -->
      <main class="flex-1 min-w-0">
        <!-- Mobile Header -->
        <header class="lg:hidden sticky top-0 z-30 bg-[#0f172a]/95 backdrop-blur border-b border-slate-800 px-4 py-3 flex items-center justify-between">
          <div class="flex items-center gap-2.5">
            <div class="w-8 h-8 rounded-lg bg-[#38003c] border border-[#00ff87]/40 flex items-center justify-center font-black text-xs text-[#00ff87]">FPL</div>
            <div>
              <div class="font-black text-sm text-white">فانتازي برو</div>
              <div class="text-[10px] text-[#00ff87]">الجولة ${state.currentGW} • مباشر</div>
            </div>
          </div>
          <button onclick="changeTeamId()" class="px-3 py-1.5 rounded-lg bg-slate-800 text-[11px] font-bold text-slate-200">
            ${state.teamId ? `#${state.teamId}` : 'ربط الفريق'}
          </button>
        </header>

        ${state.error && state.bootstrap ? `
          <div class="mx-4 mt-4 bg-rose-500/15 border border-rose-500/40 rounded-xl p-3 text-xs text-rose-200 flex items-center justify-between">
            <span>${state.error}</span>
            <button onclick="state.error=null; render();" class="font-bold px-2">✕</button>
          </div>
        ` : ''}

        <div class="p-4 sm:p-6 max-w-7xl mx-auto">
          ${contentHtml}
        </div>
      </main>
    </div>

    <!-- Mobile Bottom Nav -->
    <nav class="lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-[#0f172a]/95 backdrop-blur border-t border-slate-800 px-1 py-1.5 overflow-x-auto">
      <div class="flex items-center justify-between min-w-max gap-1 px-1">
        ${NAV_ITEMS.map((item) => `
          <button onclick="setTab('${item.id}')" class="mobile-tab ${state.activeTab === item.id ? 'active' : 'text-slate-400'} flex flex-col items-center px-2.5 py-1 rounded-lg text-[10px] font-bold">
            <span class="text-base leading-none mb-1">${item.icon}</span>
            <span>${item.label.split(' ')[0]}</span>
          </button>
        `).join('')}
      </div>
    </nav>
  `;
}

// Start App
initApp();
window.changeTeamId = function () {
  localStorage.removeItem('fpl_team_id');
  state.teamId = '';
  state.entry = null;
  state.picksData = null;
  state.liveData = null;
  state.activeTab = 'squad';
  render();
};
// --- Smart Advisor Fix: Filter out low-minute players & cap xGI outliers ---
function calcPlayerScore(player) {
  const minRequiredMins = Math.max(90, (state.currentGW - 1) * 45);
  const mins = player.minutes || 0;
  const form = parseFloat(player.form) || 0;
  const epNext = parseFloat(player.ep_next) || 0;
  const xgi = Math.min(1.2, parseFloat(player.expected_goal_involvements_per_90) || 0);
  const next5 = getPlayerNextFixtures(player.team, 5);
  const avgFDR = next5.reduce((s, x) => s + x.avgDiff, 0) / (next5.length || 1);
  const fdrScore = Math.max(0, (5 - avgFDR) * 10);

  const availMult =
    player.status === 'a'
      ? 1
      : player.chance_of_playing_next_round != null
      ? player.chance_of_playing_next_round / 100
      : 0.4;

  // Heavy penalty if player isn't a regular starter
  const minsMult = mins >= minRequiredMins ? 1 : Math.max(0.15, mins / minRequiredMins);
  const ptsPerGame = parseFloat(player.points_per_game) || 0;

  const raw = (form * 5 + epNext * 4.5 + ptsPerGame * 3.5 + xgi * 18 + fdrScore) * availMult * minsMult;
  return Math.min(99, Math.max(5, Math.round(raw)));
}

const _origRenderAdvisorTab = renderAdvisorTab;
renderAdvisorTab = function () {
  if (!state.picksData) return renderConnectPrompt();
  const minRequiredMins = Math.max(90, (state.currentGW - 1) * 45);
  const origElements = state.bootstrap.elements;
  // Temporarily filter pool to nailed starters only for advisor suggestions
  state.bootstrap.elements = origElements.filter(
    (p) => (p.minutes || 0) >= minRequiredMins && (parseFloat(p.form) || 0) >= 2.0
  );
  const html = _origRenderAdvisorTab();
  state.bootstrap.elements = origElements;
  return html;
};
// --- AI Chat Advisor (OpenRouter + Gemini) ---
(function initAIChatWidget() {
  const aiState = {
    open: false,
    showSettings: false,
    loading: false,
    provider: localStorage.getItem('fpl_ai_provider') || 'openrouter',
    openrouterKey: localStorage.getItem('fpl_or_key') || '',
    geminiKey: localStorage.getItem('fpl_gem_key') || '',
    model: localStorage.getItem('fpl_ai_model') || 'google/gemini-2.5-flash',
    messages: []
  };

  function buildSquadContext() {
    if (!state.picksData || !state.bootstrap) {
      return 'أنت خبير فانتازي الدوري الإنجليزي (FPL). أجب بالعربية بشكل مباشر وعملي.';
    }
    const teamsMap = Object.fromEntries(state.bootstrap.teams.map((t) => [t.id, t.short_name]));
    const elemsMap = Object.fromEntries(state.bootstrap.elements.map((e) => [e.id, e]));
    const posMap = { 1: 'GKP', 2: 'DEF', 3: 'MID', 4: 'FWD' };

    const squadLines = state.picksData.picks.map((p) => {
      const el = elemsMap[p.element];
      if (!el) return '';
      const role = p.position <= 11 ? 'أساسي' : 'دكة';
      const cap = p.is_captain ? ' (كابتن)' : p.is_vice_captain ? ' (نائب)' : '';
      return `- ${el.web_name} (${posMap[el.element_type]} - ${teamsMap[el.team]}) | £${(el.now_cost / 10).toFixed(1)}m | فورمة: ${el.form} | نقاط: ${el.total_points} | ${role}${cap}`;
    }).filter(Boolean).join('\n');

    const bank = ((state.picksData.entry_history?.bank || 0) / 10).toFixed(1);
    const val = ((state.picksData.entry_history?.value || 0) / 10).toFixed(1);

    return `أنت مستشار محترف في فانتازي الدوري الإنجليزي (FPL). أجب باللغة العربية بأسلوب مباشر وعملي ومختصر.
معلومات المستخدم الحالية (الجولة ${state.currentGW}):
- قيمة الفريق: £${val}m | البنك المتاح: £${bank}m
- التشكيلة:
${squadLines}`;
  }

  function renderAI() {
    let root = document.getElementById('fpl-ai-root');
    if (!root) {
      root = document.createElement('div');
      root.id = 'fpl-ai-root';
      document.body.appendChild(root);
    }

    const activeKey = aiState.provider === 'gemini' ? aiState.geminiKey : aiState.openrouterKey;
    const presetModels = aiState.provider === 'gemini'
      ? ['gemini-2.5-flash', 'gemini-2.5-pro']
      : ['google/gemini-2.5-flash', 'deepseek/deepseek-chat', 'anthropic/claude-3.5-sonnet', 'openai/gpt-4o-mini'];

    root.innerHTML = `
      <button id="ai-fab-btn" style="position:fixed;bottom:82px;left:16px;z-index:9998;background:linear-gradient(135deg,#00ff87,#00c896);color:#06141b;border:none;border-radius:999px;padding:12px 16px;font-weight:800;font-size:14px;box-shadow:0 6px 20px rgba(0,255,135,0.35);cursor:pointer;">
        🤖 مستشار AI
      </button>
      ${aiState.open ? `
      <div style="position:fixed;inset:0;z-index:9999;background:rgba(5,10,20,0.92);display:flex;flex-direction:column;font-family:inherit;color:#fff;direction:rtl;">
        <div style="display:flex;justify-content:space-between;align-items:center;padding:14px 16px;background:#0f172a;border-bottom:1px solid #1e293b;">
          <div style="font-weight:800;font-size:16px;">🤖 المستشار الذكي (${aiState.provider === 'gemini' ? 'Gemini' : 'OpenRouter'})</div>
          <div style="display:flex;gap:8px;">
            <button id="ai-toggle-settings" style="background:#1e293b;color:#fff;border:1px solid #334155;border-radius:8px;padding:6px 10px;cursor:pointer;">⚙️ الإعدادات</button>
            <button id="ai-close-btn" style="background:#ef4444;color:#fff;border:none;border-radius:8px;padding:6px 12px;font-weight:700;cursor:pointer;">✕</button>
          </div>
        </div>

        ${aiState.showSettings ? `
        <div style="padding:14px 16px;background:#111827;border-bottom:1px solid #1e293b;display:flex;flex-direction:column;gap:10px;">
          <div>
            <label style="font-size:12px;color:#94a3b8;display:block;margin-bottom:4px;">المزوّد (Provider):</label>
            <select id="ai-provider-sel" style="width:100%;padding:8px;border-radius:8px;background:#1e293b;color:#fff;border:1px solid #334155;">
              <option value="openrouter" ${aiState.provider === 'openrouter' ? 'selected' : ''}>OpenRouter</option>
              <option value="gemini" ${aiState.provider === 'gemini' ? 'selected' : ''}>Google Gemini (AI Studio)</option>
            </select>
          </div>
          <div>
            <label style="font-size:12px;color:#94a3b8;display:block;margin-bottom:4px;">مفتاح API (${aiState.provider === 'gemini' ? 'Gemini Key' : 'OpenRouter Key'}):</label>
            <input id="ai-key-input" type="password" value="${activeKey}" placeholder="الصق مفتاح الـ API هنا..." style="width:100%;padding:8px;border-radius:8px;background:#1e293b;color:#fff;border:1px solid #334155;box-sizing:border-box;" />
          </div>
          <div>
            <label style="font-size:12px;color:#94a3b8;display:block;margin-bottom:4px;">النموذج (اختر أو اكتب اسمه يدوياً):</label>
            <input id="ai-model-input" type="text" value="${aiState.model}" list="ai-models-list" style="width:100%;padding:8px;border-radius:8px;background:#1e293b;color:#fff;border:1px solid #334155;box-sizing:border-box;" />
            <datalist id="ai-models-list">
              ${presetModels.map((m) => `<option value="${m}"></option>`).join('')}
            </datalist>
          </div>
          <button id="ai-save-settings" style="background:#00ff87;color:#06141b;border:none;border-radius:8px;padding:10px;font-weight:800;cursor:pointer;">حفظ الإعدادات</button>
        </div>` : ''}

        <div id="ai-chat-body" style="flex:1;overflow-y:auto;padding:14px 16px;display:flex;flex-direction:column;gap:10px;">
          ${aiState.messages.length === 0 ? `
            <div style="text-align:center;color:#94a3b8;margin-top:20px;font-size:14px;">
              اسألني عن تشكيلتك، الكابتن، أو الانتقالات!
              <div style="display:flex;flex-wrap:wrap;gap:8px;justify-content:center;margin-top:14px;">
                <button class="ai-quick" data-q="قيّم تشكيلتي الحالية ومنو أضعف لاعب لازم أبيعه؟" style="background:#1e293b;color:#e2e8f0;border:1px solid #334155;border-radius:999px;padding:8px 12px;font-size:12px;cursor:pointer;">قيّم تشكيلتي</button>
                <button class="ai-quick" data-q="منو أفضل خيار للكابتن في تشكيلتي للجولة القادمة؟" style="background:#1e293b;color:#e2e8f0;border:1px solid #334155;border-radius:999px;padding:8px 12px;font-size:12px;cursor:pointer;">منو أكبتن؟</button>
              </div>
            </div>
          ` : aiState.messages.map((m) => `
            <div style="align-self:${m.role === 'user' ? 'flex-start' : 'flex-end'};max-width:88%;padding:10px 14px;border-radius:12px;white-space:pre-wrap;line-height:1.6;font-size:14px;background:${m.role === 'user' ? '#0ea5e9' : '#1e293b'};color:#fff;">
              ${m.content.replace(/</g, '&lt;')}
            </div>
          `).join('')}
          ${aiState.loading ? '<div style="color:#00ff87;font-size:13px;">جاري التحليل...</div>' : ''}
        </div>

        <div style="padding:12px;background:#0f172a;border-top:1px solid #1e293b;display:flex;gap:8px;">
          <input id="ai-msg-input" type="text" placeholder="اكتب سؤالك هنا..." style="flex:1;padding:10px 12px;border-radius:10px;background:#1e293b;color:#fff;border:1px solid #334155;font-size:14px;" />
          <button id="ai-send-btn" style="background:#00ff87;color:#06141b;border:none;border-radius:10px;padding:0 16px;font-weight:800;cursor:pointer;">إرسال</button>
        </div>
      </div>` : ''}
    `;

    document.getElementById('ai-fab-btn').onclick = () => { aiState.open = true; if (!activeKey) aiState.showSettings = true; renderAI(); };
    if (!aiState.open) return;

    document.getElementById('ai-close-btn').onclick = () => { aiState.open = false; renderAI(); };
    document.getElementById('ai-toggle-settings').onclick = () => { aiState.showSettings = !aiState.showSettings; renderAI(); };

    if (aiState.showSettings) {
      document.getElementById('ai-provider-sel').onchange = (e) => {
        aiState.provider = e.target.value;
        aiState.model = aiState.provider === 'gemini' ? 'gemini-2.5-flash' : 'google/gemini-2.5-flash';
        renderAI();
      };
      document.getElementById('ai-save-settings').onclick = () => {
        const keyVal = document.getElementById('ai-key-input').value.trim();
        const modelVal = document.getElementById('ai-model-input').value.trim();
        if (aiState.provider === 'gemini') {
          aiState.geminiKey = keyVal;
          localStorage.setItem('fpl_gem_key', keyVal);
        } else {
          aiState.openrouterKey = keyVal;
          localStorage.setItem('fpl_or_key', keyVal);
        }
        aiState.model = modelVal;
        localStorage.setItem('fpl_ai_provider', aiState.provider);
        localStorage.setItem('fpl_ai_model', modelVal);
        aiState.showSettings = false;
        renderAI();
      };
    }

    async function sendMessage(text) {
      const msg = (text || '').trim();
      if (!msg || aiState.loading) return;
      const key = aiState.provider === 'gemini' ? aiState.geminiKey : aiState.openrouterKey;
      if (!key) { aiState.showSettings = true; renderAI(); return; }

      aiState.messages.push({ role: 'user', content: msg });
      aiState.loading = true;
      renderAI();

      try {
        const res = await fetch('/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            provider: aiState.provider,
            apiKey: key,
            model: aiState.model,
            systemPrompt: buildSquadContext(),
            messages: aiState.messages.slice(-8)
          })
        });
        const data = await res.json();
        aiState.messages.push({ role: 'assistant', content: data.reply || ('خطأ: ' + (data.error || 'غير معروف')) });
      } catch (err) {
        aiState.messages.push({ role: 'assistant', content: 'تعذر الاتصال: ' + err.message });
      } finally {
        aiState.loading = false;
        renderAI();
        const body = document.getElementById('ai-chat-body');
        if (body) body.scrollTop = body.scrollHeight;
      }
    }

    document.getElementById('ai-send-btn').onclick = () => sendMessage(document.getElementById('ai-msg-input').value);
    document.getElementById('ai-msg-input').onkeydown = (e) => { if (e.key === 'Enter') sendMessage(e.target.value); };
    document.querySelectorAll('.ai-quick').forEach((btn) => { btn.onclick = () => sendMessage(btn.dataset.q); });
  }

  renderAI();
})();
// --- Auto-Inject Official Premier League Player Photos ---
(function initPlayerPhotos() {
  let nameMap = null;
  let scheduled = false;

  function buildNameMap() {
    if (!state?.bootstrap?.elements) return null;
    if (nameMap) return nameMap;
    nameMap = new Map();
    for (const el of state.bootstrap.elements) {
      if (el.web_name && el.code) {
        // Prefer higher-minutes player if two players share the exact same short name
        const existing = nameMap.get(el.web_name);
        if (!existing || (el.minutes || 0) > (existing.minutes || 0)) {
          nameMap.set(el.web_name, el);
        }
      }
    }
    return nameMap;
  }

  function injectPhotos() {
    scheduled = false;
    const map = buildNameMap();
    if (!map) return;

    const candidates = document.querySelectorAll('div, span, strong, b, td, h3, h4');
    for (const node of candidates) {
      if (node.dataset.photoAdded || node.children.length > 0) continue;
      const text = node.textContent.trim();
      if (text.length < 3 || text.length > 25) continue;

      const player = map.get(text);
      if (!player) continue;

      node.dataset.photoAdded = '1';
      const imgUrl = `https://resources.premierleague.com/premierleague/photos/players/110x140/p${player.code}.png`;
      const isCentered = getComputedStyle(node).textAlign === 'center' || getComputedStyle(node.parentElement).textAlign === 'center';

      const img = document.createElement('img');
      img.src = imgUrl;
      img.alt = player.web_name;
      img.loading = 'lazy';
      img.onerror = function () { this.remove(); };

      if (isCentered) {
        // Pitch card style (portrait above name)
        img.style.cssText = 'display:block;width:44px;height:44px;object-fit:cover;object-position:top;border-radius:50%;margin:2px auto 4px;background:rgba(255,255,255,0.08);border:1.5px solid rgba(0,255,135,0.45);';
        node.parentElement.insertBefore(img, node);
      } else {
        // List/Table style (mini avatar next to name)
        img.style.cssText = 'display:inline-block;width:26px;height:26px;object-fit:cover;object-position:top;border-radius:50%;vertical-align:middle;margin-left:6px;background:rgba(255,255,255,0.08);border:1px solid rgba(255,255,255,0.2);';
        node.prepend(img);
      }
    }
  }

  const observer = new MutationObserver(() => {
    if (!scheduled) {
      scheduled = true;
      requestAnimationFrame(injectPhotos);
    }
  });

  observer.observe(document.body, { childList: true, subtree: true });
  setTimeout(injectPhotos, 1000);
})();
// --- Upgrade AI Context: Add Next 3 Fixtures, Injuries & Top Targets ---
(function upgradeAIContext() {
  const _origFetch = window.fetch;
  window.fetch = async function (url, options) {
    if (url === '/api/chat' && options && options.body && state?.picksData && state?.bootstrap) {
      try {
        const body = JSON.parse(options.body);
        const teamsMap = Object.fromEntries(state.bootstrap.teams.map((t) => [t.id, t.short_name]));
        const elemsMap = Object.fromEntries(state.bootstrap.elements.map((e) => [e.id, e]));
        const posMap = { 1: 'GKP', 2: 'DEF', 3: 'MID', 4: 'FWD' };
        const fixtures = state.fixtures || [];
        const nextGW = (state.currentGW || 1) + 1;

        function getNext3(teamId) {
          const upcoming = fixtures
            .filter((f) => !f.finished && f.event && (f.team_h === teamId || f.team_a === teamId))
            .sort((a, b) => a.event - b.event)
            .slice(0, 3);
          if (!upcoming.length) return 'غير متاح';
          return upcoming.map((f) => {
            const isHome = f.team_h === teamId;
            const opp = teamsMap[isHome ? f.team_a : f.team_h] || '?';
            const diff = isHome ? f.team_h_difficulty : f.team_a_difficulty;
            return `GW${f.event}: ${opp}(${isHome ? 'H' : 'A'}, صعوبة ${diff})`;
          }).join(' | ');
        }

        const squadLines = state.picksData.picks.map((p) => {
          const el = elemsMap[p.element];
          if (!el) return '';
          const role = p.position <= 11 ? 'أساسي' : 'دكة';
          const cap = p.is_captain ? ' [كابتن]' : p.is_vice_captain ? ' [نائب]' : '';
          const status = el.status !== 'a' ? ` [تنبيه: ${el.news || 'مصاب/غير مؤكد'}]` : '';
          return `- ${el.web_name} (${posMap[el.element_type]} - ${teamsMap[el.team]}) | £${(el.now_cost / 10).toFixed(1)}m | فورمة: ${el.form} | دقائق: ${el.minutes} | ${role}${cap}${status} | المباريات: ${getNext3(el.team)}`;
        }).filter(Boolean).join('\n');

        const minMins = Math.max(90, ((state.currentGW || 1) - 1) * 45);
        const topTargets = [...state.bootstrap.elements]
          .filter((e) => e.status === 'a' && (e.minutes || 0) >= minMins)
          .sort((a, b) => (parseFloat(b.form) || 0) - (parseFloat(a.form) || 0))
          .slice(0, 10)
          .map((e) => `- ${e.web_name} (${posMap[e.element_type]} - ${teamsMap[e.team]}) | £${(e.now_cost / 10).toFixed(1)}m | فورمة: ${e.form} | القادم: ${getNext3(e.team)}`)
          .join('\n');

        const bank = ((state.picksData.entry_history?.bank || 0) / 10).toFixed(1);
        const val = ((state.picksData.entry_history?.value || 0) / 10).toFixed(1);

        body.systemPrompt = `أنت مستشار محترف في فانتازي الدوري الإنجليزي (FPL). أجب بالعربية بأسلوب مباشر وعملي ومبني فقط على البيانات الحقيقية التالية (لا تخمّن مباريات من عندك).
معلومات الفريق (الجولة الحالية: ${state.currentGW} | الجولة القادمة: ${nextGW}):
- قيمة الفريق: £${val}m | البنك المتاح: £${bank}m

تشكيلة المستخدم ومباريات كل لاعب القادمة (H=ملعبه، A=خارج ملعبه، الصعوبة من 1 سهل إلى 5 صعب):
${squadLines}

أبرز 10 لاعبين في فورمة عالية حالياً كخيارات انتقال محتملة:
${topTargets}`;

        options = { ...options, body: JSON.stringify(body) };
      } catch (e) {}
    }
    return _origFetch.call(this, url, options);
  };
})();
// --- Chips Strategy & Triple Captain Analyzer (Next 6 GWs + DGW/BGW) ---
(function initChipsAdvisor() {
  let cachedHistoryTeamId = null;
  let cachedChips = null;

  async function getUsedChips(teamId) {
    if (!teamId) return [];
    if (cachedHistoryTeamId === teamId && cachedChips) return cachedChips;
    try {
      const r = await fetch(`/api/fpl?endpoint=entry/${teamId}/history/`);
      const d = await r.json();
      cachedHistoryTeamId = teamId;
      cachedChips = Array.isArray(d.chips) ? d.chips : [];
      return cachedChips;
    } catch {
      return [];
    }
  }

  const _prevFetch = window.fetch;
  window.fetch = async function (url, options) {
    if (url === '/api/chat' && options && options.body && state?.picksData && state?.bootstrap) {
      try {
        const body = JSON.parse(options.body);
        const used = await getUsedChips(state.teamId);
        const usedNames = used.map((c) => c.name);
        const chipLabels = {
          '3xc': 'Triple Captain (تريبل كابتن)',
          'bboost': 'Bench Boost (بنش بوست)',
          'freehit': 'Free Hit (فري هيت)',
          'wildcard': 'Wildcard (وايلد كارد)'
        };

        const usedText = used.length
          ? used.map((c) => `${chipLabels[c.name] || c.name} في GW${c.event}`).join('، ')
          : 'لم يتم استخدام أي خاصية بعد';

        const remaining = Object.keys(chipLabels)
          .filter((k) => !usedNames.includes(k))
          .map((k) => chipLabels[k]);

        const teamsMap = Object.fromEntries(state.bootstrap.teams.map((t) => [t.id, t.short_name]));
        const elemsMap = Object.fromEntries(state.bootstrap.elements.map((e) => [e.id, e]));
        const fixtures = state.fixtures || [];
        const startGW = (state.currentGW || 1) + 1;
        const endGW = startGW + 5;

        // Scan next 6 GWs for each squad player (spot DGW, BGW, and easy home fixtures)
        const tcCandidates = state.picksData.picks.map((p) => {
          const el = elemsMap[p.element];
          if (!el) return '';
          const gwSummary = [];
          for (let gw = startGW; gw <= endGW; gw++) {
            const matches = fixtures.filter(
              (f) => f.event === gw && (f.team_h === el.team || f.team_a === el.team)
            );
            if (matches.length === 0) {
              gwSummary.push(`GW${gw}: BLANK`);
            } else {
              const str = matches.map((f) => {
                const isH = f.team_h === el.team;
                const opp = teamsMap[isH ? f.team_a : f.team_h] || '?';
                const diff = isH ? f.team_h_difficulty : f.team_a_difficulty;
                return `${opp}(${isH ? 'H' : 'A'},${diff})`;
              }).join('+');
              gwSummary.push(`GW${gw}:${matches.length > 1 ? ' [DGW!] ' : ' '}${str}`);
            }
          }
          return `- ${el.web_name} (${teamsMap[el.team]} | فورمة ${el.form}): ${gwSummary.join(' | ')}`;
        }).filter(Boolean).join('\n');

        body.systemPrompt = (body.systemPrompt || '') + `

=== حالة الخواص (Chips) وجدول الـ 6 جولات القادمة (GW${startGW} إلى GW${endGW}) ===
- الخواص المستخدمة سابقاً: ${usedText}
- الخواص المتبقية حالياً: ${remaining.length ? remaining.join('، ') : 'لا توجد خواص متبقية'}
- جدول لاعبي التشكيلة للـ 6 جولات القادمة (ملاحظة: DGW = جولة مزدوجة، BLANK = لا توجد مباراة، الرقم 1-2 سهل، 4-5 صعب):
${tcCandidates}

تعليمات إضافية للخواص:
- عند السؤال عن Triple Captain، رشّح أفضل لاعب وأفضل جولة محددة بناءً على وجود DGW أو مباراة سهلة على ملعبه (H, صعوبة 2) مع فورمة عالية، واذكر إن كان الأفضل الانتظار لجولة مزدوجة لاحقاً.
- عند السؤال عن الخواص المتبقية، اعطِ خطة واضحة لكل خاصية متبقية فقط (لا تقترح خاصية مستخدمة سابقاً).`;

        options = { ...options, body: JSON.stringify(body) };
      } catch (e) {}
    }
    return _prevFetch.call(this, url, options);
  };

  // Inject 2 quick buttons into the AI chat bar
  const obs = new MutationObserver(() => {
    const input = document.getElementById('ai-msg-input');
    const sendBtn = document.getElementById('ai-send-btn');
    if (!input || !sendBtn || document.getElementById('ai-chips-bar')) return;

    const bar = document.createElement('div');
    bar.id = 'ai-chips-bar';
    bar.style.cssText = 'display:flex;gap:6px;padding:8px 12px 0;background:#0f172a;overflow-x:auto;';
    bar.innerHTML = `
      <button type="button" data-q="ما هو أفضل خيار وجولة لاستخدام Triple Captain من تشكيلتي خلال الـ 6 جولات القادمة؟ وهل أستخدمها الآن أم أنتظر؟" style="white-space:nowrap;background:#1e293b;color:#00ff87;border:1px solid #334155;border-radius:999px;padding:6px 10px;font-size:12px;cursor:pointer;">🎯 أفضل تريبل كابتن</button>
      <button type="button" data-q="اعطني أفضل خطة وتوقيت لاستعمال الخواص المتبقية عندي (Chips) بناءً على تشكيلتي والـ 6 جولات القادمة." style="white-space:nowrap;background:#1e293b;color:#38bdf8;border:1px solid #334155;border-radius:999px;padding:6px 10px;font-size:12px;cursor:pointer;">🃏 خطة الخواص المتبقية</button>
    `;
    input.parentElement.parentElement.insertBefore(bar, input.parentElement);

    bar.querySelectorAll('button').forEach((btn) => {
      btn.onclick = () => {
        input.value = btn.dataset.q;
        sendBtn.click();
      };
    });
  });
  obs.observe(document.body, { childList: true, subtree: true });
})();
// --- Final Unified AI Context (6 GWs + Chips + Injuries + Top Targets) ---
(function initUnifiedAIContext() {
  let cachedTeam = null;
  let cachedChips = null;

  async function getUsedChips(teamId) {
    if (!teamId) return [];
    if (cachedTeam === teamId && cachedChips) return cachedChips;
    try {
      const r = await fetch(`/api/fpl?endpoint=entry/${teamId}/history/`);
      const d = await r.json();
      cachedTeam = teamId;
      cachedChips = Array.isArray(d.chips) ? d.chips : [];
      return cachedChips;
    } catch {
      return [];
    }
  }

  const _prevFetch = window.fetch;
  window.fetch = async function (url, options) {
    if (url === '/api/chat' && options && options.body && state?.picksData && state?.bootstrap) {
      try {
        const body = JSON.parse(options.body);
        const used = await getUsedChips(state.teamId);
        const usedNames = used.map((c) => c.name);
        const chipLabels = {
          '3xc': 'Triple Captain (تريبل كابتن)',
          'bboost': 'Bench Boost (بنش بوست)',
          'freehit': 'Free Hit (فري هيت)',
          'wildcard': 'Wildcard (وايلد كارد)'
        };

        const usedText = used.length
          ? used.map((c) => `${chipLabels[c.name] || c.name} في GW${c.event}`).join('، ')
          : 'لم يتم استخدام أي خاصية بعد';

        const remaining = Object.keys(chipLabels)
          .filter((k) => !usedNames.includes(k))
          .map((k) => chipLabels[k]);

        const teamsMap = Object.fromEntries(state.bootstrap.teams.map((t) => [t.id, t.short_name]));
        const elemsMap = Object.fromEntries(state.bootstrap.elements.map((e) => [e.id, e]));
        const posMap = { 1: 'GKP', 2: 'DEF', 3: 'MID', 4: 'FWD' };
        const fixtures = state.fixtures || [];
        const startGW = (state.currentGW || 1) + 1;
        const endGW = startGW + 5;

        function getNext6(teamId) {
          const gwList = [];
          for (let gw = startGW; gw <= endGW; gw++) {
            const matches = fixtures.filter(
              (f) => f.event === gw && (f.team_h === teamId || f.team_a === teamId)
            );
            if (!matches.length) {
              gwList.push(`GW${gw}: BLANK`);
            } else {
              const str = matches.map((f) => {
                const isH = f.team_h === teamId;
                const opp = teamsMap[isH ? f.team_a : f.team_h] || '?';
                const diff = isH ? f.team_h_difficulty : f.team_a_difficulty;
                return `${opp}(${isH ? 'H' : 'A'},${diff})`;
              }).join('+');
              gwList.push(`GW${gw}:${matches.length > 1 ? '[DGW] ' : ''}${str}`);
            }
          }
          return gwList.join(' | ');
        }

        const squadLines = state.picksData.picks.map((p) => {
          const el = elemsMap[p.element];
          if (!el) return '';
          const role = p.position <= 11 ? 'أساسي' : 'دكة';
          const cap = p.is_captain ? ' [كابتن]' : p.is_vice_captain ? ' [نائب]' : '';
          const status = el.status !== 'a' ? ` [تنبيه: ${el.news || 'مصاب/غير مؤكد'}]` : '';
          return `- ${el.web_name} (${posMap[el.element_type]} - ${teamsMap[el.team]}) | £${(el.now_cost / 10).toFixed(1)}m | فورمة: ${el.form} | دقائق: ${el.minutes} | ${role}${cap}${status}\n  المباريات: ${getNext6(el.team)}`;
        }).filter(Boolean).join('\n');

        const minMins = Math.max(90, ((state.currentGW || 1) - 1) * 45);
        const topTargets = [...state.bootstrap.elements]
          .filter((e) => e.status === 'a' && (e.minutes || 0) >= minMins)
          .sort((a, b) => (parseFloat(b.form) || 0) - (parseFloat(a.form) || 0))
          .slice(0, 10)
          .map((e) => `- ${e.web_name} (${posMap[e.element_type]} - ${teamsMap[e.team]}) | £${(e.now_cost / 10).toFixed(1)}m | فورمة: ${e.form} | ${getNext6(e.team)}`)
          .join('\n');

        const bank = ((state.picksData.entry_history?.bank || 0) / 10).toFixed(1);
        const val = ((state.picksData.entry_history?.value || 0) / 10).toFixed(1);

        body.systemPrompt = `أنت مستشار محترف في فانتازي الدوري الإنجليزي (FPL). أجب بالعربية بأسلوب مباشر وعملي ومبني فقط على البيانات الحقيقية التالية.
معلومات الفريق (الجولة الحالية: ${state.currentGW} | جدول التحليل: GW${startGW} إلى GW${endGW}):
- قيمة الفريق: £${val}m | البنك المتاح: £${bank}m
- الخواص المستخدمة سابقاً: ${usedText}
- الخواص المتبقية حالياً: ${remaining.length ? remaining.join('، ') : 'لا توجد خواص متبقية'}

تشكيلة المستخدم ومباريات الـ 6 جولات القادمة (H=ملعبه، A=خارج ملعبه، الرقم 1-2 سهل و4-5 صعب، DGW=جولة مزدوجة، BLANK=لا مباراة):
${squadLines}

أبرز 10 لاعبين في فورمة عالية حالياً كخيارات انتقال:
${topTargets}`;

        options = { ...options, body: JSON.stringify(body) };
        // Use ?v=2 to bypass the older fetch wrappers cleanly
        return _prevFetch.call(this, '/api/chat?v=2', options);
      } catch (e) {}
    }
    return _prevFetch.call(this, url, options);
  };
})();

