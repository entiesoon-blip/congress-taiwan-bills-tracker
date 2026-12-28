// Live Congressional Taiwan Support Tracker Integration, Dynamic Congress Auto-Updater & Address Lookup
window.addEventListener('DOMContentLoaded', function() {
  if (typeof state === 'undefined') return;
  if (typeof STAGE_BADGES !== 'undefined') STAGE_BADGES.to_president = 'bg-orange-500/15 text-orange-300 border-orange-500/30';

  const TRACKER_SHEET_ID = '1mdaAJWzUlD_beW-wg3Ag0_bNQaTie77te79jf11zzY4';

  state.addressInput = state.addressInput || '';
  state.addressLoading = false;
  state.addressError = '';
  state.addressResult = null;
  state.syncStatusMsg = '';
  state.congressFilter = state.congressFilter || 'CURRENT';
  state.legGradeFilter = state.legGradeFilter || 'ALL';
  state.supportFilter = state.supportFilter === 'BIPARTISAN' ? 'ALL' : (state.supportFilter || 'ALL');
  state.billsDisplayLimit = state.billsDisplayLimit || 60;
  state.openModalBillId = null;
  state.initialLoading = true;

  const loadedSummaryCongresses = new Set();
  const loadingSummaryCongresses = new Set();

  const FIPS_TO_STATE = {
    '01':'AL','02':'AK','04':'AZ','05':'AR','06':'CA','08':'CO','09':'CT','10':'DE','11':'DC','12':'FL',
    '13':'GA','15':'HI','16':'ID','17':'IL','18':'IN','19':'IA','20':'KS','21':'KY','22':'LA','23':'ME',
    '24':'MD','25':'MA','26':'MI','27':'MN','28':'MS','29':'MO','30':'MT','31':'NE','32':'NV','33':'NH',
    '34':'NJ','35':'NM','36':'NY','37':'NC','38':'ND','39':'OH','40':'OK','41':'OR','42':'PA','44':'RI',
    '45':'SC','46':'SD','47':'TN','48':'TX','49':'UT','50':'VT','51':'VA','53':'WA','54':'WV','55':'WI',
    '56':'WY','60':'AS','66':'GU','69':'MP','72':'PR','78':'VI'
  };

  const TYPE_PREFIX = {
    s: 'S.',
    hr: 'H.R.',
    sres: 'S.Res.',
    hres: 'H.Res.',
    sconres: 'S.Con.Res.',
    hconres: 'H.Con.Res.',
    sjres: 'S.J.Res.',
    hjres: 'H.J.Res.'
  };

  const TYPE_SLUG = {
    s: 'senate-bill',
    hr: 'house-bill',
    sres: 'senate-resolution',
    hres: 'house-resolution',
    sconres: 'senate-concurrent-resolution',
    hconres: 'house-concurrent-resolution',
    sjres: 'senate-joint-resolution',
    hjres: 'house-joint-resolution'
  };

  function escapeJsArg(str) {
    return escapeHtml(str).replace(/'/g, '&#39;');
  }

  function ordinalSuffix(n) {
    const num = parseInt(n, 10) || 0;
    const s = ['th', 'st', 'nd', 'rd'];
    const v = num % 100;
    return num + (s[(v - 20) % 10] || s[v] || s[0]);
  }

  function congressYears(n) {
    const startYear = 1789 + (n - 1) * 2;
    return startYear + '–' + (startYear + 1);
  }

  function normDist(d) {
    if (d === null || d === undefined) return null;
    const s = String(d).trim();
    if (!s || /^n\/a$/i.test(s) || /^senate$/i.test(s)) return null;
    if (/at\s*large|^0$/i.test(s)) return 'At Large';
    return s.replace(/^0+/, '') || 'At Large';
  }

  function parseMember(str) {
    if (!str || !String(str).trim()) return null;
    const s = String(str).trim();
    const role = s.startsWith('Sen.') ? 'Sen.' : (s.startsWith('Del.') ? 'Del.' : 'Rep.');
    const chamber = role === 'Sen.' ? 'Senate' : 'House';
    const m = s.match(/\[([A-Z])-([A-Z]{2})(?:-([^\]]+))?\]/);
    const party = m ? m[1] : 'U';
    const st = m ? m[2] : '';
    const district = normDist(m && m[3] ? m[3] : null);
    const namePart = s.replace(/^(Sen\.|Rep\.|Del\.)\s*/, '').split(/\[|\(/)[0].trim();
    const lastName = (namePart.split(',')[0] || '').trim().toLowerCase();
    const id = (chamber === 'House' && district
      ? 'house|' + st + '|' + district + '|' + lastName
      : chamber + '|' + st + '|' + lastName).toLowerCase();
    return {
      id,
      raw: s,
      role,
      chamber,
      name: namePart,
      displayName: role + ' ' + namePart,
      party,
      state: st,
      district
    };
  }

  function classifyStage(action, title) {
    const a = String(action || '');
    const t = String(title || '');
    if (/\bPublic Law\b|\bBecame Law\b|\bSigned by President\b/i.test(a) || /\(P\.L\.\s*\d+-\d+\)/i.test(t)) {
      return { key: 'enacted', label: 'Enacted (Public Law)', step: 5 };
    }
    const notFailed = !/Failed|Committee Agreed|veto message|indefin[ei]tely postponed/i.test(a);
    if (
      notFailed &&
      !/\bVetoed\b|\bPocket Vetoed\b/i.test(a) &&
      /Cleared for White House|Presented to President/i.test(a)
    ) {
      return { key: 'to_president', label: 'Presented to President', step: 4 };
    }
    if (
      notFailed &&
      /Received in the Senate|Received in the House|Held at the desk|Passed Senate|Passed House|Measure passed (?:House|Senate)|Motion to reconsider laid on the table|Resolution agreed to in (?:Senate|House)|considered, and agreed to|ordered measure printed as passed|Message on (?:Senate|House) action/i.test(a)
    ) {
      return { key: 'passed_chamber', label: 'Passed 1st Chamber / Desk', step: 3 };
    }
    if (
      /Placed on (?:Senate Legislative|the Union|the House) Calendar|Ordered to be Reported|Calendar No\.|filed written report|Reported (?:to|by) (?:Senate|House|Committee)/i.test(a)
    ) {
      return { key: 'calendar', label: 'Committee Reported / Calendar', step: 2 };
    }
    return { key: 'committee', label: 'In Committee', step: 1 };
  }

  function classifyTheme(title, summary) {
    const t = (title + ' ' + summary).toLowerCase();
    if (/space|undersea|cable|cyber|innovation|uncrewed|energy|lng|nuclear|semiconductor|ai /.test(t)) {
      return 'Energy, Space & Tech Resilience';
    }
    if (/tax|internal revenue|imf|monetary|financial|conflict deterrence|regulatory|treasury|embargo|tariff|trade|market/.test(t)) {
      return 'Economic, Tax & Financial Deterrence';
    }
    if (/porcupine|defense|ndaa|armed services|arms export|munitions|deter prc|sos act|plus act|appropriations|coast guard/.test(t)) {
      return 'Defense & Military Deterrence';
    }
    if (/2758|representative office|allies fund|solidarity|holy see|vatican|americas|blue skies|travel|interpol|pacific|indo-pacific|assurance|reinforcement/.test(t)) {
      return 'Diplomatic & International Space';
    }
    return 'Democracy & Bilateral Relations';
  }

  function isFormerLawmaker(l) {
    return /^Former\b/i.test(String((l && l.caucusStatus) || ''));
  }

  function normalizeCompanionTitle(title) {
    return String(title || '')
      .replace(/\s*\((?:House|Senate)(?:\s+Companion)?\)\s*$/i, '')
      .replace(/\s+of\s+20\d\d\s*$/i, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  function escapeRegex(s) {
    return String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function normNameStr(s) {
    return String(s || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/"[^"]*"/g, ' ')
      .replace(/\b(jr|sr|ii|iii|iv)\.?\b/gi, ' ')
      .replace(/[^a-zA-Z\s-]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  const NICK_GROUPS = [
    ['chuck', 'charles'], ['bob', 'bobby', 'rob', 'robert'], ['jim', 'jimmy', 'james'],
    ['bill', 'billy', 'will', 'william'], ['ted', 'ed', 'eddie', 'edward'],
    ['mike', 'michael'], ['tom', 'tommy', 'thomas'], ['dan', 'danny', 'daniel'],
    ['joe', 'joey', 'joseph'], ['rick', 'dick', 'rich', 'richard'], ['steve', 'steven', 'stephen'],
    ['dave', 'david'], ['andy', 'andrew'], ['jeff', 'jeffrey'], ['brad', 'bradley'],
    ['matt', 'matthew'], ['pat', 'patrick'], ['sam', 'samuel'], ['tony', 'anthony'],
    ['nick', 'nicholas'], ['gabe', 'gabriel'], ['debbie', 'deb', 'deborah'],
    ['gerry', 'gerald'], ['pete', 'peter'], ['chris', 'christopher'], ['greg', 'gregory'],
    ['ben', 'benjamin'], ['tim', 'timothy'], ['al', 'albert', 'alexander', 'alan', 'alfred'],
    ['hal', 'harold'], ['jack', 'john', 'johnny'], ['randy', 'randall', 'randolph'],
    ['buddy', 'earl'], ['chip', 'charles'], ['buddy', 'carter'], ['don', 'donald'],
    ['ron', 'ronald'], ['ken', 'kenneth'], ['larry', 'lawrence'], ['ray', 'raymond'],
    ['gus', 'constantine'], ['hank', 'henry'], ['phil', 'philip'], ['alex', 'alexander'],
    ['suzie', 'susan', 'suzan'], ['maggy', 'margaret'], ['kathy', 'kathleen', 'katherine']
  ];

  function firstTokensCompatible(mFirst, legFirstTokens) {
    if (!mFirst) return true;
    const mParts = mFirst.split(/\s+/).filter(Boolean);
    if (mParts.length === 0) return true;
    const primary = mParts[0];
    const legClean = legFirstTokens.filter(Boolean);
    for (const lt of legClean) {
      if (lt === primary) return true;
      if (primary.length >= 3 && lt.length >= 3 && (lt.startsWith(primary) || primary.startsWith(lt))) {
        return true;
      }
      if (NICK_GROUPS.some(g => g.includes(primary) && g.includes(lt))) return true;
    }
    if (primary.length === 1 && mParts.length > 1) {
      const mid = mParts[1];
      if (legClean.some(lt => lt === mid || (mid.length >= 3 && lt.startsWith(mid)))) return true;
    }
    if (primary.length === 1 && legClean.some(lt => lt.startsWith(primary))) return true;
    return false;
  }

  function findSittingLawmaker(member, legList) {
    if (!member || !member.name) return null;
    const commaParts = member.name.split(',');
    const lastNorm = normNameStr(commaParts[0] || '');
    const firstNorm = normNameStr(commaParts.slice(1).join(' '));
    if (!lastNorm) return null;
    const lastRe = new RegExp('(?:^|\\s|-)' + escapeRegex(lastNorm) + '$');
    const candidates = legList.filter(l => {
      if (l.state !== member.state || l.chamber !== member.chamber) return false;
      if (member.party && member.party !== 'U' && l.party !== member.party) return false;
      const lNorm = normNameStr(l.name);
      return lastRe.test(lNorm);
    });
    if (candidates.length === 0) return null;
    const matched = candidates.find(l => {
      const lNorm = normNameStr(l.name);
      const withoutLast = lNorm.replace(lastRe, '').trim();
      const legTokens = withoutLast.split(/[\s-]+/).filter(Boolean);
      return firstTokensCompatible(firstNorm, legTokens);
    });
    if (matched) return matched;
    if (candidates.length === 1 && !firstNorm) return candidates[0];
    return null;
  }

  function computeCongressMetadata(bills, selectedCongress) {
    const allCongresses = [...new Set(
      (bills || []).map(b => b.congress).filter(Boolean)
    )].sort((a, b) => b - a);
    const fallbackNum = Math.floor((new Date().getFullYear() - 1789) / 2) + 1;
    const latestCongress = allCongresses.length ? allCongresses[0] : fallbackNum;
    const activeNum = selectedCongress === 'ALL'
      ? latestCongress
      : (parseInt(selectedCongress, 10) || latestCongress);
    const ord = ordinalSuffix(activeNum);
    let banner = ord + ' U.S. Congress (' + congressYears(activeNum) + ')';
    if (selectedCongress === 'ALL' && allCongresses.length > 1) {
      const oldest = allCongresses[allCongresses.length - 1];
      const startY = 1789 + (oldest - 1) * 2;
      const endY = 1789 + (latestCongress - 1) * 2 + 1;
      banner = ordinalSuffix(oldest) + '–' + ordinalSuffix(latestCongress) + ' U.S. Congress (' + startY + '–' + endY + ')';
    }
    const scoped = selectedCongress === 'ALL'
      ? (bills || [])
      : (bills || []).filter(b => b.congress === activeNum);
    const enacted = scoped.filter(b => b.stage && b.stage.key === 'enacted');
    let enactedSubtitle = '';
    if (enacted.length > 0) {
      enactedSubtitle = enacted.slice(0, 3).map(b => {
        const pl1 = String(b.latestAction || '').match(/Public Law(?:\s+No:?)?\s*(\d+-\d+)/i);
        const pl2 = String(b.title || '').match(/P\.L\.\s*(\d+-\d+)/i);
        const pl = (pl1 && pl1[1]) || (pl2 && pl2[1]);
        return pl ? 'PL ' + pl + ' (' + b.shortNumber + ')' : b.shortNumber;
      }).join(' · ');
      if (enacted.length > 3) enactedSubtitle += ' (+' + (enacted.length - 3) + ' more)';
    } else {
      const calCount = scoped.filter(b => b.stage && b.stage.key === 'calendar').length;
      enactedSubtitle = calCount + ' on calendar · awaiting floor vote';
    }
    return {
      allCongresses,
      latestCongress,
      activeCongress: activeNum,
      congressOrd: ord,
      congressBanner: banner,
      enactedSubtitle
    };
  }

  function parseSupportTrackerBills(rows) {
    const header = rows && rows[0] ? rows[0].map(h => String(h || '').trim()) : [];
    const hasSummary = header.some(h => /^summary$/i.test(h)) || header.length >= 14;
    const bills = [];
    rows.forEach((r, idx) => {
      if (!r) return;
      const cRaw = String(r[0] || '').trim();
      if (!cRaw || /^congress$/i.test(cRaw)) return;
      const congress = parseInt(cRaw, 10);
      if (!congress) return;
      const typeLower = String(r[1] || '').trim().toLowerCase().replace(/[^a-z]/g, '');
      const numRaw = String(r[2] || '').trim().replace(/\.0$/, '');
      if (!typeLower || !numRaw) return;
      const prefix = TYPE_PREFIX[typeLower] || typeLower.toUpperCase();
      const shortNumber = prefix + ' ' + numRaw;
      const ord = ordinalSuffix(congress);
      const billNumber = '[' + ord + '] ' + shortNumber;
      const chamber = typeLower.startsWith('s') ? 'Senate' : 'House';
      const title = String(r[3] || '').trim();
      const latestAction = String(r[4] || '').trim();
      const houseRollCall = String(r[5] || '').trim();
      const senateRollCall = String(r[6] || '').trim();
      const latestActionDate = String(r[7] || '').trim();
      const sponsor = parseMember(String(r[8] || ''));
      const cosponsorCount = parseInt(String(r[9] || '0').replace(/[^\d-]/g, ''), 10) || 0;
      const dateIntroduced = String(r[10] || '').trim();
      const daysPending = parseInt(String(r[11] || '0').replace(/[^\d-]/g, ''), 10) || 0;
      const summaryRaw = hasSummary ? String(r[12] || '').trim() : '';
      const summaryLoaded = hasSummary;
      const summary = hasSummary
        ? (summaryRaw || (latestAction === 'Synced'
            ? 'Historical milestone measure from the ' + ord + ' U.S. Congress tracked for legislative voting & support scoring.'
            : 'Direct statutory text matched; pending CRS summary publication.'))
        : '';
      let link = String((hasSummary ? r[13] : r[12]) || '').trim();
      const slug = TYPE_SLUG[typeLower] || 'bill';
      if (!link) {
        link = 'https://www.congress.gov/bill/' + ord + '-congress/' + slug + '/' + numRaw;
      } else if (link.includes('/senate-bill/') && slug !== 'senate-bill') {
        link = link.replace('/senate-bill/', '/' + slug + '/');
      }
      const id = congress + '-' + typeLower + '-' + numRaw;
      bills.push({
        id,
        congress,
        congressOrd: ord,
        type: typeLower,
        number: numRaw,
        rowNumber: idx + 1,
        billNumber,
        shortNumber,
        chamber,
        title,
        cleanTitle: title.replace(/\s*\((?:House|Senate)(?:\s+Companion)?\)\s*$/i, '').trim(),
        summary,
        summaryLoaded,
        latestAction,
        latestActionDate,
        houseRollCall,
        senateRollCall,
        sponsor,
        cosponsorCount,
        cosponsors: [],
        dateIntroduced,
        daysPending,
        link,
        stage: classifyStage(latestAction, title),
        theme: classifyTheme(title, summary),
        companionBill: null,
        companionId: null
      });
    });

    const byCongShort = {};
    bills.forEach(b => {
      byCongShort[b.congress + '|' + b.shortNumber.toUpperCase()] = b;
    });

    bills.forEach(b => {
      const m = b.summary.match(/companion to ((?:S\.|H\.R\.|S\.Res\.|H\.Res\.|H\.Con\.Res\.|S\.Con\.Res\.)\s*\d+)/i);
      if (m) {
        const key = b.congress + '|' + m[1].replace(/\s+/g, ' ').trim().toUpperCase();
        const other = byCongShort[key];
        if (other && other.id !== b.id && other.chamber !== b.chamber) {
          b.companionBill = other.shortNumber;
          b.companionId = other.id;
          other.companionBill = b.shortNumber;
          other.companionId = b.id;
        }
      }
    });

    const pairs119 = [
      ['H.R. 33', 'S. 199'],
      ['S.Res. 86', 'H.Res. 148'],
      ['S. 821', 'H.R. 1512'],
      ['H.R. 5626', 'S. 3979'],
      ['H.Res. 1278', 'S.Res. 754'],
      ['H.Res. 1366', 'S.Res. 657'],
      ['S. 2722', 'H.R. 7873'],
      ['H.R. 910', 'S. 1900']
    ];
    pairs119.forEach(([a, c]) => {
      const ba = byCongShort['119|' + a.toUpperCase()];
      const bc = byCongShort['119|' + c.toUpperCase()];
      if (ba && bc) {
        if (!ba.companionId) { ba.companionBill = bc.shortNumber; ba.companionId = bc.id; }
        if (!bc.companionId) { bc.companionBill = ba.shortNumber; bc.companionId = ba.id; }
      }
    });

    bills.forEach(b => {
      if (b.companionId) return;
      const nb = normalizeCompanionTitle(b.title);
      const bHasCompTag = /\((?:House|Senate)\s+Companion\)/i.test(b.title || '');
      const match = bills.find(o => {
        if (o.congress !== b.congress || o.id === b.id || o.chamber === b.chamber) return false;
        const no = normalizeCompanionTitle(o.title);
        if (no === nb) return true;
        const oHasCompTag = /\((?:House|Senate)\s+Companion\)/i.test(o.title || '');
        if ((bHasCompTag || oHasCompTag) && nb.length >= 12 && no.length >= 12) {
          return no.startsWith(nb) || nb.startsWith(no);
        }
        return false;
      });
      if (match) {
        b.companionBill = match.shortNumber;
        b.companionId = match.id;
        if (!match.companionId) {
          match.companionBill = b.shortNumber;
          match.companionId = b.id;
        }
      }
    });

    return bills;
  }

  function parseSupportTrackerMembers(rows) {
    const legMap = {};
    rows.forEach(r => {
      if (!r) return;
      const fullName = String(r[0] || '').trim();
      if (!fullName || /^name$/i.test(fullName)) return;
      const chRaw = String(r[1] || '').trim();
      const chamber = /^s/i.test(chRaw) ? 'Senate' : 'House';
      const pRaw = String(r[2] || '').trim();
      const party = /^r/i.test(pRaw) ? 'R' : (/^d/i.test(pRaw) ? 'D' : 'I');
      const stateCode = String(r[3] || '').trim().toUpperCase();
      if (stateCode.length !== 2) return;
      const district = normDist(r[4]);
      const yearsInOffice = parseFloat(String(r[5] || '0')) || 0;
      const sponsoredCount = parseInt(String(r[6] || '0'), 10) || 0;
      const cosponsoredCount = parseInt(String(r[7] || '0'), 10) || 0;
      const yeaVotes = parseInt(String(r[8] || '0'), 10) || 0;
      const nayVotes = parseInt(String(r[9] || '0'), 10) || 0;
      const caucusRaw = String(r[10] || '').trim();
      const caucusStatus = (!caucusRaw || /^no$/i.test(caucusRaw)) ? 'No' : caucusRaw;
      const rawScore = parseFloat(String(r[11] || '0')) || 0;
      const annualizedScore = parseFloat(String(r[12] || '0')) || 0;
      const grade = String(r[13] || '').trim() || 'N/A';
      const role = chamber === 'Senate'
        ? 'Sen.'
        : (['GU', 'AS', 'DC', 'VI', 'MP', 'PR'].includes(stateCode) ? 'Del.' : 'Rep.');
      const lastGuess = (fullName.split(/\s+/).pop() || '').toLowerCase();
      const id = (chamber === 'House' && district
        ? 'house|' + stateCode + '|' + district + '|' + lastGuess
        : chamber + '|' + stateCode + '|' + lastGuess).toLowerCase();
      legMap[id] = {
        id,
        name: fullName,
        displayName: role + ' ' + fullName,
        role,
        chamber,
        party,
        state: stateCode,
        district,
        yearsInOffice,
        caucusStatus,
        grade,
        rawScore,
        annualizedScore,
        yeaVotes,
        nayVotes,
        sponsoredCount,
        cosponsoredCount,
        totalInvolvement: sponsoredCount + cosponsoredCount,
        sponsoredBills: [],
        cosponsoredBills: []
      };
    });
    return legMap;
  }

  function linkSummaryCompanions(bills) {
    const byCongShort = {};
    bills.forEach(b => {
      byCongShort[`${b.congress}|${b.shortNumber.toUpperCase()}`] = b;
    });
    bills.forEach(b => {
      const m = (b.summary || '').match(/companion to ((?:S\.|H\.R\.|S\.Res\.|H\.Res\.|H\.Con\.Res\.|S\.Con\.Res\.)\s*\d+)/i);
      if (m) {
        const key = `${b.congress}|${m[1].replace(/\s+/g, ' ').trim().toUpperCase()}`;
        const other = byCongShort[key];
        if (other && other.id !== b.id && other.chamber !== b.chamber) {
          b.companionBill = other.shortNumber;
          b.companionId = other.id;
          other.companionBill = b.shortNumber;
          other.companionId = b.id;
        }
      }
    });
  }

  function rebuildSupportTrackerDataset(billsRows, trackerRows, prevById) {
    const bills = parseSupportTrackerBills(billsRows || []);
    const billsById = {};
    bills.forEach(b => {
      if (!b.summaryLoaded && prevById && prevById[b.id] && prevById[b.id].summaryLoaded) {
        b.summary = prevById[b.id].summary;
        b.summaryLoaded = true;
        b.theme = classifyTheme(b.title, b.summary);
      }
      billsById[b.id] = b;
    });
    linkSummaryCompanions(bills);

    const legMap = parseSupportTrackerMembers(trackerRows || []);
    const legList = Object.values(legMap);

    bills.forEach(b => {
      if (!b.sponsor) return;
      const leg = findSittingLawmaker(b.sponsor, legList);
      if (leg) {
        b.sponsor.id = leg.id;
        b.sponsor.displayName = leg.displayName;
        if (!leg.sponsoredBills.some(x => x.id === b.id)) {
          leg.sponsoredBills.push({
            id: b.id,
            shortNumber: b.shortNumber,
            billNumber: b.billNumber,
            congress: b.congress
          });
        }
      } else {
        b.sponsor.id = null;
        b.sponsor.isFormer = true;
      }
    });

    const legislators = legList.sort((a, b) =>
      (b.annualizedScore - a.annualizedScore) ||
      (b.rawScore - a.rawScore) ||
      (b.totalInvolvement - a.totalInvolvement) ||
      a.state.localeCompare(b.state) ||
      a.name.localeCompare(b.name)
    );

    return {
      spreadsheetId: TRACKER_SHEET_ID,
      spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${TRACKER_SHEET_ID}/edit`,
      bills,
      billsById,
      legislators,
      totalBills: bills.length,
      totalLegislators: legislators.length,
      activeLegislatorsCount: legislators.filter(l => l.totalInvolvement > 0).length
    };
  }
  function fetchGvizSheet(spreadsheetId, sheetName, tqQuery) {
    return new Promise((resolve, reject) => {
      const cbName = '__gvizCb_' + Date.now() + '_' + Math.floor(Math.random() * 100000);
      const script = document.createElement('script');
      const timer = setTimeout(() => {
        if (window[cbName]) {
          delete window[cbName];
          if (script.parentNode) script.parentNode.removeChild(script);
          reject(new Error('Google Sheet request timed out.'));
        }
      }, 25000);

      window[cbName] = function(resp) {
        clearTimeout(timer);
        delete window[cbName];
        if (script.parentNode) script.parentNode.removeChild(script);
        if (!resp || resp.status === 'error' || !resp.table) {
          reject(new Error('Sheet not readable'));
          return;
        }
        const cols = (resp.table.cols || []).map(c => c.label || '');
        const rows = (resp.table.rows || []).map(r =>
          (r.c || []).map(cell => {
            if (!cell) return '';
            if (cell.f !== undefined && cell.f !== null) return String(cell.f);
            if (cell.v !== undefined && cell.v !== null) return String(cell.v);
            return '';
          })
        );
        if (cols.some(Boolean)) {
          resolve([cols, ...rows]);
        } else {
          resolve(rows);
        }
      };

      script.onerror = function() {
        clearTimeout(timer);
        delete window[cbName];
        if (script.parentNode) script.parentNode.removeChild(script);
        reject(new Error('Sheet load failed'));
      };

      const tqx = `responseHandler:${cbName}`;
      const sheetParam = sheetName ? `&sheet=${encodeURIComponent(sheetName)}` : '';
      const tqParam = tqQuery ? `&headers=1&tq=${encodeURIComponent(tqQuery)}` : '';
      script.src = `https://docs.google.com/spreadsheets/d/${spreadsheetId}/gviz/tq?tqx=${encodeURIComponent(tqx)}${sheetParam}${tqParam}`;
      document.body.appendChild(script);
    });
  }

  async function ensureSummariesForCongress(congressNum) {
    if (!congressNum || !state.data || !state.data.billsById) return;
    if (loadedSummaryCongresses.has(congressNum) || loadingSummaryCongresses.has(congressNum)) return;
    loadingSummaryCongresses.add(congressNum);
    try {
      const rows = await fetchGvizSheet(TRACKER_SHEET_ID, 'Bills', `select A,B,C,M where A = ${congressNum}`);
      let updated = 0;
      rows.forEach(r => {
        if (!r) return;
        const c = parseInt(String(r[0] || '').trim(), 10);
        if (!c) return;
        const t = String(r[1] || '').trim().toLowerCase().replace(/[^a-z]/g, '');
        const n = String(r[2] || '').trim().replace(/\.0$/, '');
        const bill = state.data && state.data.billsById ? state.data.billsById[`${c}-${t}-${n}`] : null;
        if (bill) {
          const sRaw = String(r[3] || '').trim();
          bill.summary = sRaw || (bill.latestAction === 'Synced'
            ? `Historical milestone measure from the ${bill.congressOrd} U.S. Congress tracked for legislative voting & support scoring.`
            : 'Direct statutory text matched; pending CRS summary publication.');
          bill.summaryLoaded = true;
          bill.theme = classifyTheme(bill.title, bill.summary);
          updated++;
        }
      });
      if (updated > 0) {
        loadedSummaryCongresses.add(congressNum);
        linkSummaryCompanions(state.data.bills);
        if (state.openModalBillId && state.data.billsById[state.openModalBillId]) {
          const openBill = state.data.billsById[state.openModalBillId];
          if (openBill.congress === congressNum) window.openBillModal(openBill.id);
        }
        render();
      }
    } catch (_) {
    } finally {
      loadingSummaryCongresses.delete(congressNum);
    }
  }
  window.syncFromGoogleSheet = async function() {
    if (state.syncing) return;
    state.syncing = true;
    state.syncStatusMsg = '';
    const prevById = (state.data && state.data.billsById) ? state.data.billsById : null;
    try {
      const FAST_BILLS_TQ = 'select A,B,C,D,E,F,G,H,I,J,K,L,N';
      const [billsResult, trackerResult] = await Promise.allSettled([
        fetchGvizSheet(TRACKER_SHEET_ID, 'Bills', FAST_BILLS_TQ).catch(() => fetchGvizSheet(TRACKER_SHEET_ID, 'Bills')),
        fetchGvizSheet(TRACKER_SHEET_ID, 'Tracker')
      ]);

      const billsOk = billsResult.status === 'fulfilled' && Array.isArray(billsResult.value) && billsResult.value.length >= 1;
      const trackerOk = trackerResult.status === 'fulfilled' && Array.isArray(trackerResult.value) && trackerResult.value.length > 10;

      if (billsOk && trackerOk) {
        state.data = rebuildSupportTrackerDataset(billsResult.value, trackerResult.value, prevById);
      } else if (billsOk && state.data && state.data.legislators) {
        const rebuilt = rebuildSupportTrackerDataset(billsResult.value, [], prevById);
        state.data.bills = rebuilt.bills;
        state.data.billsById = rebuilt.billsById;
        state.data.totalBills = rebuilt.totalBills;
      }
      if (state.data && state.data.bills && state.data.bills.length > 0 && state.data.bills[0].summaryLoaded) {
        loadedSummaryCongresses.clear();
        state.data.bills.forEach(b => { if (b.summaryLoaded && b.congress) loadedSummaryCongresses.add(b.congress); });
      }
    } catch (_) {
    } finally {
      state.syncing = false;
      state.initialLoading = false;
      state.syncStatusMsg = '';
      render();
      if (state.data && state.data.bills && state.congressFilter !== 'ALL') {
        const meta = computeCongressMetadata(state.data.bills, state.congressFilter);
        ensureSummariesForCongress(meta.activeCongress);
      }
    }
  };

  window.onCongressFilterChange = function(val) {
    state.congressFilter = val;
    state.billsDisplayLimit = 60;
    render();
    if (state.data && state.data.bills && val !== 'ALL') {
      const meta = computeCongressMetadata(state.data.bills, val);
      ensureSummariesForCongress(meta.activeCongress);
    }
  };

  function getCongressScopedBills() {
    if (!state.data || !state.data.bills) return [];
    const meta = computeCongressMetadata(state.data.bills, state.congressFilter);
    if (state.congressFilter === 'ALL') return state.data.bills;
    const hasCongressField = state.data.bills.some(b => typeof b.congress === 'number');
    if (!hasCongressField) return state.data.bills;
    return state.data.bills.filter(b => b.congress === meta.activeCongress);
  }

  window.getFilteredBills = function() {
    if (!state.data) return [];
    const q = (state.search || '').trim().toLowerCase();
    const scoped = getCongressScopedBills();
    const list = scoped.filter(b => {
      if (state.chamberFilter !== 'ALL' && b.chamber !== state.chamberFilter) return false;
      if (state.stageFilter !== 'ALL' && b.stage.key !== state.stageFilter) return false;
      if (state.themeFilter !== 'ALL' && b.theme !== state.themeFilter) return false;
      if (state.supportFilter === 'COMPANION' && !b.companionId && !b.companionBill) return false;
      if (state.supportFilter === 'ROLLCALL' && !b.houseRollCall && !b.senateRollCall) return false;
      if (q) {
        const hay = [
          b.billNumber,
          b.shortNumber,
          b.title,
          b.summary,
          b.latestAction,
          b.theme,
          b.houseRollCall || '',
          b.senateRollCall || '',
          b.sponsor ? b.sponsor.raw : ''
        ].join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    list.sort((a, b) => {
      if (state.sortBy === 'cosponsors_desc') return b.cosponsorCount - a.cosponsorCount || a.rowNumber - b.rowNumber;
      if (state.sortBy === 'action_desc') return (b.latestActionDate || '').localeCompare(a.latestActionDate || '');
      if (state.sortBy === 'intro_desc') return (b.dateIntroduced || '').localeCompare(a.dateIntroduced || '');
      if (state.sortBy === 'pending_desc') return b.daysPending - a.daysPending;
      if (state.sortBy === 'stage_desc') return b.stage.step - a.stage.step || b.cosponsorCount - a.cosponsorCount;
      return a.rowNumber - b.rowNumber;
    });
    return list;
  };

  function getLegSponsoredList(l) {
    return Array.isArray(l.sponsoredBills) ? l.sponsoredBills : [];
  }

  function formatLegSponsoredLabel(item) {
    return typeof item === 'string' ? item : (item.shortNumber || '');
  }

  function formatLegSponsoredKey(item) {
    return typeof item === 'string' ? item : (item.id || item.shortNumber || '');
  }
  window.getFilteredLegislators = function() {
    if (!state.data) return [];
    const q = (state.legSearch || '').trim().toLowerCase();
    const matchedIds = state.addressResult
      ? new Set([
          ...(state.addressResult.senators || []).map(s => s.id),
          ...(state.addressResult.rep ? [state.addressResult.rep.id] : [])
        ])
      : null;

    return state.data.legislators.filter(l => {
      if (matchedIds && !matchedIds.has(l.id)) return false;
      if (state.legChamberFilter !== 'ALL' && l.chamber !== state.legChamberFilter) return false;
      if (state.legPartyFilter !== 'ALL' && l.party !== state.legPartyFilter) return false;
      if (state.legStateFilter !== 'ALL' && l.state !== state.legStateFilter) return false;
      if (state.legActivityFilter === 'ACTIVE' && l.totalInvolvement === 0) return false;
      if (state.legActivityFilter === 'ZERO' && l.totalInvolvement > 0) return false;
      if (state.legCaucusFilter === 'MEMBER' && !['Member', 'Co-Chair'].includes(l.caucusStatus)) return false;
      if (state.legCaucusFilter === 'NON_MEMBER' && ['Member', 'Co-Chair'].includes(l.caucusStatus)) return false;
      if (state.legGradeFilter !== 'ALL' && String(l.grade || '').toUpperCase() !== state.legGradeFilter) return false;
      if (q) {
        const distStr = l.district ? `${l.state}-${l.district} ${l.state} ${l.district}` : l.state;
        const billStr = getLegSponsoredList(l).map(formatLegSponsoredLabel).join(' ');
        const hay = `${l.displayName} ${l.name} ${l.state} ${distStr} ${l.party}-${l.state} ${l.caucusStatus || ''} Grade:${l.grade || ''} ${billStr}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  };

  function findHouseRepForDistrict(legislators, stCode, dist) {
    const active = legislators.filter(l => l.state === stCode && l.chamber === 'House' && !isFormerLawmaker(l));
    let rep = active.find(l => String(l.district) === String(dist));
    if (!rep && (dist === 'At Large' || String(dist) === '0')) {
      rep = active.find(l => String(l.district) === '1' || /at\s*large/i.test(String(l.district || '')));
      if (!rep && active.length === 1) rep = active[0];
    }
    return rep || null;
  }

  function extractDistrictNumber(cdObj) {
    if (!cdObj) return 'At Large';
    const dynamicCdKey = Object.keys(cdObj).find(k => /^CD\d+$/i.test(k));
    let raw = (dynamicCdKey && cdObj[dynamicCdKey]) || cdObj.CD120 || cdObj.CD119 || cdObj.CD118 || cdObj.CD117 || cdObj.CD || cdObj.BASENAME || '';
    raw = String(raw).trim();
    if (!raw || raw === '00' || raw === '98' || /at\s*large|delegate|resident/i.test(raw)) return 'At Large';
    const numMatch = raw.match(/^\d+$/);
    if (numMatch) {
      const stripped = raw.replace(/^0+/, '');
      return stripped || 'At Large';
    }
    return raw;
  }

  window.lookupByAddress = function(addrStr) {
    const q = (addrStr !== undefined ? addrStr : state.addressInput).trim();
    state.addressInput = q;
    if (!q) {
      state.addressError = 'Please enter a full U.S. street address (e.g., "350 Fifth Ave, New York, NY 10118") or State-District (e.g., "CA-40" or "NY-17").';
      state.addressResult = null;
      render();
      return;
    }

    const sdMatch = q.match(/^([A-Za-z]{2})[\s\-]+(\d+|At[\s\-]?Large)$/i);
    if (sdMatch) {
      const st = sdMatch[1].toUpperCase();
      const rawDist = sdMatch[2];
      const dist = /^0$|^at/i.test(rawDist) ? 'At Large' : rawDist.replace(/^0+/, '');
      const senators = state.data.legislators.filter(l => l.state === st && l.chamber === 'Senate' && !isFormerLawmaker(l));
      const rep = findHouseRepForDistrict(state.data.legislators, st, dist);
      if (senators.length || rep) {
        state.addressLoading = false;
        state.addressError = '';
        state.addressResult = {
          matchedAddress: `${st} Congressional District ${dist}`,
          state: st,
          district: dist,
          senators,
          rep
        };
        render();
        return;
      }
    }
    state.addressLoading = true;
    state.addressError = '';
    render();

    const cbName = '__censusCb_' + Date.now() + '_' + Math.floor(Math.random() * 10000);
    const script = document.createElement('script');
    const timeoutId = setTimeout(() => {
      if (window[cbName]) {
        delete window[cbName];
        if (script.parentNode) script.parentNode.removeChild(script);
        state.addressLoading = false;
        state.addressError = 'Address lookup timed out. Please include Street, City, and State/ZIP (e.g. "350 Fifth Ave, New York, NY 10118"), or enter your district directly (e.g. "NY-17").';
        render();
      }
    }, 10000);

    window[cbName] = function(resp) {
      clearTimeout(timeoutId);
      delete window[cbName];
      if (script.parentNode) script.parentNode.removeChild(script);
      state.addressLoading = false;
      try {
        const matches = resp && resp.result && resp.result.addressMatches;
        if (!matches || matches.length === 0) {
          state.addressError = 'Could not match that street address. Please include Street Number, Street Name, City, and State or ZIP (e.g., "100 Main St, Flushing, NY 11354"), or type your State-District directly (e.g., "NY-6").';
          state.addressResult = null;
          render();
          return;
        }
        const best = matches[0];
        const geos = best.geographies || {};
        const cdKey = Object.keys(geos).find(k => k.toLowerCase().includes('congressional district'));
        const cdArr = cdKey ? geos[cdKey] : [];
        const cdObj = cdArr && cdArr[0] ? cdArr[0] : null;
        const stFips = (cdObj && cdObj.STATE) || (best.addressComponents && best.addressComponents.state) || '';
        const stCode = FIPS_TO_STATE[stFips] || (best.addressComponents && best.addressComponents.state) || '';
        const dist = extractDistrictNumber(cdObj);

        const senators = state.data.legislators.filter(l => l.state === stCode && l.chamber === 'Senate' && !isFormerLawmaker(l));
        const rep = findHouseRepForDistrict(state.data.legislators, stCode, dist);
        state.addressResult = {
          matchedAddress: best.matchedAddress || q,
          state: stCode,
          district: dist,
          senators,
          rep
        };
      } catch (err) {
        state.addressError = 'Error parsing congressional district response: ' + err.message;
      }
      render();
    };

    script.onerror = function() {
      clearTimeout(timeoutId);
      delete window[cbName];
      if (script.parentNode) script.parentNode.removeChild(script);
      state.addressLoading = false;
      state.addressError = 'Could not reach the U.S. Census Geocoder service. You can also enter your State & District directly (e.g. "CA-40" or "NY-17").';
      render();
    };

    script.src = `https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress?address=${encodeURIComponent(q)}&benchmark=Public_AR_Current&vintage=Current_Current&format=jsonp&callback=${cbName}`;
    document.body.appendChild(script);
  };

  function gradeBadgeHtml(grade) {
    if (!grade || grade === 'N/A') return `<span class="text-slate-500">—</span>`;
    const cls = grade === 'A'
      ? 'bg-emerald-500/20 text-emerald-300'
      : (grade === 'B'
        ? 'bg-blue-500/20 text-blue-300'
        : (grade === 'C' ? 'bg-slate-700 text-slate-300' : 'bg-red-500/15 text-red-300'));
    return `<span class="px-2 py-0.5 rounded font-bold font-mono text-xs ${cls}">${escapeHtml(grade)}</span>`;
  }

  window.renderAddressLookupCard = function() {
    const res = state.addressResult;
    const myLawmakers = res ? [...(res.senators || []), ...(res.rep ? [res.rep] : [])] : [];
    return `
      <div class="bg-gradient-to-r from-slate-900 via-blue-950/30 to-slate-900 border border-blue-500/30 rounded-xl p-4 space-y-3 shadow-md">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div class="flex items-center gap-2">
              <span class="px-2 py-0.5 rounded text-[11px] font-bold uppercase tracking-wider bg-blue-600 text-white">Constituent Address Lookup</span>
              <span class="text-xs text-slate-400">Powered by U.S. Census Bureau Congressional District Geocoder</span>
            </div>
            <h3 class="text-sm sm:text-base font-bold text-white mt-1">Find Your 2 U.S. Senators & House Representative by Street Address</h3>
          </div>
          ${res ? `
            <button onclick="state.addressResult = null; state.addressError = ''; state.addressInput = ''; state.legStateFilter = 'ALL'; render();" class="text-xs text-slate-400 hover:text-white px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 transition">
              Clear Address Lookup ✕
            </button>
          ` : ''}
        </div>

        <form onsubmit="event.preventDefault(); lookupByAddress(document.getElementById('constituent-address-input').value);" class="flex flex-col sm:flex-row gap-2.5">
          <input
            id="constituent-address-input"
            type="text"
            value="${escapeHtml(state.addressInput)}"
            oninput="state.addressInput = this.value;"
            placeholder="Enter full U.S. street address (e.g. 350 Fifth Ave, New York, NY 10118) or District (e.g. CA-40, NY-17)..."
            class="flex-1 bg-slate-950 border border-slate-700 rounded-lg px-3.5 py-2 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
          />
          <button
            type="submit"
            class="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold shrink-0 transition shadow"
          >
            ${state.addressLoading ? '⟳ Geocoding Address...' : 'Find My Lawmakers →'}
          </button>
        </form>

        ${state.addressError ? `
          <div class="text-xs text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3.5 py-2.5">
            ${escapeHtml(state.addressError)}
          </div>
        ` : ''}
        ${res ? `
          <div class="pt-2 border-t border-slate-800/80 space-y-3">
            <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span class="text-emerald-400 font-medium">✓ Matched: <strong>${escapeHtml(res.matchedAddress)}</strong></span>
              <span class="px-2.5 py-0.5 rounded-full font-mono bg-blue-500/20 text-blue-300 border border-blue-500/30">
                State: <strong>${escapeHtml(res.state)}</strong> · Congressional District: <strong>${escapeHtml(res.district)}</strong>
              </span>
            </div>

            <div class="grid grid-cols-1 md:grid-cols-3 gap-3">
              ${myLawmakers.map(l => `
                <div onclick="openLegislatorModal('${escapeJsArg(l.id)}')" class="cursor-pointer p-3.5 rounded-xl bg-slate-950/90 hover:bg-slate-800/90 border border-slate-700/80 hover:border-blue-500/50 transition flex flex-col justify-between gap-2">
                  <div>
                    <div class="flex items-center justify-between gap-2 mb-1">
                      <span class="text-[11px] font-bold uppercase tracking-wider ${l.chamber === 'Senate' ? 'text-amber-300' : 'text-blue-300'}">${l.chamber === 'Senate' ? 'U.S. Senator' : `House Rep (${escapeHtml(l.state)}-${escapeHtml(res.district)})`}</span>
                      ${partyBadge(l.party, l.state, l.district)}
                    </div>
                    <div class="text-base font-bold text-white">${escapeHtml(l.displayName)}</div>
                    <div class="flex flex-wrap items-center gap-1.5 mt-1.5 text-xs">
                      <span class="px-2 py-0.5 rounded bg-slate-800 text-slate-300">Taiwan Caucus: <strong>${escapeHtml(l.caucusStatus || 'No')}</strong></span>
                      ${l.grade && l.grade !== 'N/A' ? `<span class="px-2 py-0.5 rounded font-mono bg-slate-800 text-emerald-300">Grade: <strong>${escapeHtml(l.grade)}</strong></span>` : ''}
                      ${typeof l.annualizedScore === 'number' && l.annualizedScore !== 0 ? `<span class="px-2 py-0.5 rounded font-mono bg-slate-800 text-blue-300">Score: <strong>${l.annualizedScore.toFixed(2)}</strong></span>` : ''}
                    </div>
                  </div>
                  <div class="pt-2 border-t border-slate-800 flex items-center justify-between text-xs">
                    <span class="text-slate-300"><strong>${l.totalInvolvement}</strong> Taiwan bills (${l.sponsoredCount}S / ${l.cosponsoredCount}C)</span>
                    <span class="text-blue-400 font-semibold">Advocacy Profile →</span>
                  </div>
                </div>
              `).join('')}
            </div>
          </div>
        ` : ''}
      </div>
    `;
  };

  window.renderBillCards = function(bills) {
    if (!bills || bills.length === 0) {
      return `<div class="col-span-2 text-center py-12 bg-slate-900/50 border border-slate-800 rounded-xl text-slate-400">No bills match your current filters.</div>`;
    }
    const limit = state.billsDisplayLimit || 60;
    const shown = bills.slice(0, limit);
    const cardsHtml = shown.map(b => {
      const compTarget = b.companionId || b.companionBill || '';
      const rollCalls = [];
      if (b.houseRollCall) rollCalls.push(`House: ${b.houseRollCall}`);
      if (b.senateRollCall) rollCalls.push(`Senate: ${b.senateRollCall}`);
      const cardSummary = b.summary || (b.summaryLoaded ? 'No CRS summary available.' : 'Click for details & full CRS summary...');
      return `
        <div onclick="openBillModal('${escapeJsArg(b.id)}')" class="cursor-pointer group bg-slate-900 hover:bg-slate-800/80 border border-slate-800 hover:border-slate-600 rounded-xl p-4 flex flex-col justify-between transition shadow-sm">
          <div>
            <div class="flex flex-wrap items-center justify-between gap-2 mb-2">
              <div class="flex items-center gap-2">
                <span class="px-2.5 py-0.5 rounded-md text-xs font-bold ${b.chamber === 'Senate' ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30' : 'bg-blue-500/20 text-blue-300 border border-blue-500/30'}">${escapeHtml(state.congressFilter === 'ALL' ? b.billNumber : b.shortNumber)}</span>
                <span class="px-2 py-0.5 rounded text-[11px] font-medium border ${STAGE_BADGES[b.stage.key]}">${escapeHtml(b.stage.label)}</span>
              </div>
              <div class="flex items-center gap-1.5">
                ${b.companionBill ? `<span onclick="event.stopPropagation(); openBillModal('${escapeJsArg(compTarget)}')" class="px-2 py-0.5 rounded text-[11px] bg-indigo-500/15 text-indigo-300 border border-indigo-500/30 hover:bg-indigo-500/30" title="Click to view companion bill">⇄ ${escapeHtml(b.companionBill)}</span>` : ''}
                ${b.daysPending > 0 ? `<span class="text-[11px] font-mono text-slate-400">${b.daysPending}d pending</span>` : ''}
              </div>
            </div>

            <h3 class="text-base font-bold text-white group-hover:text-blue-400 transition line-clamp-2 mb-1.5">${escapeHtml(b.title)}</h3>
            <p class="text-xs text-slate-400 line-clamp-2 mb-3 leading-relaxed">${escapeHtml(cardSummary)}</p>
          </div>

          <div class="space-y-2 pt-2.5 border-t border-slate-800/90">
            <div class="flex items-center justify-between text-xs gap-2">
              <div class="flex items-center gap-1.5 truncate">
                <span class="text-slate-500">Sponsor:</span>
                <span class="text-slate-200 font-medium truncate">${escapeHtml(b.sponsor ? b.sponsor.displayName : 'Historical Record')}</span>
                ${b.sponsor ? partyBadge(b.sponsor.party, b.sponsor.state, b.sponsor.district) : ''}
              </div>
              <span class="text-[11px] text-slate-400 shrink-0">${escapeHtml(b.theme.split('&')[0].trim())}</span>
            </div>

            <div class="flex flex-wrap items-center justify-between text-[11px] gap-2">
              <span class="text-slate-300 font-medium">${b.cosponsorCount} Cosponsors</span>
              ${rollCalls.length ? `<span class="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-mono">Roll Call: ${escapeHtml(rollCalls.join(' · '))}</span>` : `<span class="text-slate-500 font-mono">${escapeHtml(b.dateIntroduced || (b.congressOrd + ' Congress'))}</span>`}
            </div>

            <div class="flex items-center justify-between text-[11px] text-slate-400 pt-0.5">
              <span class="truncate max-w-[78%]">${b.latestActionDate ? `<strong class="text-slate-300">${escapeHtml(b.latestActionDate)}:</strong> ` : ''}${escapeHtml(b.latestAction)}</span>
              <span class="text-blue-400 font-medium shrink-0">Details →</span>
            </div>
          </div>
        </div>
      `;
    }).join('');
    if (bills.length <= shown.length) return cardsHtml;
    return cardsHtml + `
      <div class="col-span-1 md:col-span-2 flex justify-center pt-2">
        <button onclick="state.billsDisplayLimit = (state.billsDisplayLimit || 60) + 60; renderBodyOnly();" class="px-5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-semibold transition shadow">
          Load More Bills (Showing ${shown.length} of ${bills.length})
        </button>
      </div>
    `;
  };
  window.renderExplorerTab = function() {
    const bills = getFilteredBills();
    const scoped = getCongressScopedBills();
    const meta = computeCongressMetadata(state.data.bills, state.congressFilter);
    const themes = ['ALL', ...new Set(scoped.map(b => b.theme))];
    const congCounts = {};
    state.data.bills.forEach(b => {
      if (b.congress) congCounts[b.congress] = (congCounts[b.congress] || 0) + 1;
    });

    return `
      <div class="space-y-4">
        <div class="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-3">
          <div class="grid grid-cols-1 md:grid-cols-12 gap-3">
            <div class="md:col-span-4 relative">
              <input
                id="bill-search-input"
                type="text"
                value="${escapeHtml(state.search)}"
                oninput="state.search = this.value; state.billsDisplayLimit = 60; renderBodyOnly();"
                placeholder="Search bills, titles, sponsors, roll calls..."
                class="w-full bg-slate-950 border border-slate-700 rounded-lg px-3.5 py-2 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
              />
            </div>
            <div class="md:col-span-2">
              <select onchange="onCongressFilterChange(this.value);" class="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200">
                <option value="CURRENT" ${state.congressFilter === 'CURRENT' ? 'selected' : ''}>Current: ${ordinalSuffix(meta.latestCongress)} (${congCounts[meta.latestCongress] || 0})</option>
                <option value="ALL" ${state.congressFilter === 'ALL' ? 'selected' : ''}>All Congresses (${state.data.bills.length})</option>
                ${meta.allCongresses.map(c => `<option value="${c}" ${String(state.congressFilter) === String(c) ? 'selected' : ''}>${ordinalSuffix(c)} (${congressYears(c)}) · ${congCounts[c] || 0}</option>`).join('')}
              </select>
            </div>
            <div class="md:col-span-2">
              <select onchange="state.chamberFilter = this.value; state.billsDisplayLimit = 60; render();" class="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200">
                <option value="ALL" ${state.chamberFilter === 'ALL' ? 'selected' : ''}>All Chambers</option>
                <option value="Senate" ${state.chamberFilter === 'Senate' ? 'selected' : ''}>Senate (S. / S.Res.)</option>
                <option value="House" ${state.chamberFilter === 'House' ? 'selected' : ''}>House (H.R. / H.Res.)</option>
              </select>
            </div>
            <div class="md:col-span-2">
              <select onchange="state.stageFilter = this.value; state.billsDisplayLimit = 60; render();" class="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200">
                <option value="ALL" ${state.stageFilter === 'ALL' ? 'selected' : ''}>All Stages</option>
                <option value="enacted" ${state.stageFilter === 'enacted' ? 'selected' : ''}>Enacted (Public Law)</option>
                <option value="to_president" ${state.stageFilter === 'to_president' ? 'selected' : ''}>Presented to President</option>
                <option value="passed_chamber" ${state.stageFilter === 'passed_chamber' ? 'selected' : ''}>Passed 1st Chamber</option>
                <option value="calendar" ${state.stageFilter === 'calendar' ? 'selected' : ''}>Calendar / Reported</option>
                <option value="committee" ${state.stageFilter === 'committee' ? 'selected' : ''}>In Committee</option>
              </select>
            </div>
            <div class="md:col-span-2">
              <select onchange="state.sortBy = this.value; state.billsDisplayLimit = 60; render();" class="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200">
                <option value="cosponsors_desc" ${state.sortBy === 'cosponsors_desc' ? 'selected' : ''}>Most Cosponsors</option>
                <option value="stage_desc" ${state.sortBy === 'stage_desc' ? 'selected' : ''}>Furthest Stage</option>
                <option value="action_desc" ${state.sortBy === 'action_desc' ? 'selected' : ''}>Latest Action</option>
                <option value="intro_desc" ${state.sortBy === 'intro_desc' ? 'selected' : ''}>Recently Introduced</option>
                <option value="pending_desc" ${state.sortBy === 'pending_desc' ? 'selected' : ''}>Days Pending</option>
                <option value="sheet_order" ${state.sortBy === 'sheet_order' ? 'selected' : ''}>Default Order</option>
              </select>
            </div>
          </div>

          <div class="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-800/80 text-xs">
            <div class="flex flex-wrap items-center gap-1.5">
              <span class="text-slate-400 mr-1">Theme:</span>
              ${themes.map(t => `
                <button
                  onclick="state.themeFilter = '${escapeJsArg(t)}'; state.billsDisplayLimit = 60; render();"
                  class="px-2.5 py-1 rounded-full transition ${state.themeFilter === t ? 'bg-blue-600 text-white font-medium' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'}"
                >${t === 'ALL' ? 'All Themes' : escapeHtml(t)}</button>
              `).join('')}
            </div>
            <div class="flex items-center gap-2">
              <button
                onclick="state.supportFilter = state.supportFilter === 'ROLLCALL' ? 'ALL' : 'ROLLCALL'; state.billsDisplayLimit = 60; render();"
                class="px-2.5 py-1 rounded-full border transition ${state.supportFilter === 'ROLLCALL' ? 'bg-emerald-600/30 border-emerald-400 text-emerald-200' : 'border-slate-700 text-slate-400 hover:text-slate-200'}"
              >Has Roll Call Vote</button>
              <button
                onclick="state.supportFilter = state.supportFilter === 'COMPANION' ? 'ALL' : 'COMPANION'; state.billsDisplayLimit = 60; render();"
                class="px-2.5 py-1 rounded-full border transition ${state.supportFilter === 'COMPANION' ? 'bg-indigo-600/30 border-indigo-400 text-indigo-200' : 'border-slate-700 text-slate-400 hover:text-slate-200'}"
              >Has Companion Bill</button>
              <span class="text-slate-400 font-mono ml-1">${bills.length} / ${scoped.length} bills</span>
            </div>
          </div>
        </div>

        <div id="bills-results-container" class="grid grid-cols-1 md:grid-cols-2 gap-4">
          ${renderBillCards(bills)}
        </div>
      </div>
    `;
  };

  window.renderBodyOnly = function() {
    const container = document.getElementById('bills-results-container');
    if (container) container.innerHTML = renderBillCards(getFilteredBills());
  };
  window.renderCompanionsTab = function() {
    const scoped = getCongressScopedBills();
    const seen = new Set();
    const pairs = [];
    scoped.forEach(b => {
      const targetId = b.companionId || b.companionBill;
      if (!targetId || seen.has(b.id)) return;
      const other = scoped.find(x => x.id === targetId || (x.congress === b.congress && x.shortNumber === b.companionBill));
      if (other && !seen.has(other.id)) {
        seen.add(b.id);
        seen.add(other.id);
        const senateBill = b.chamber === 'Senate' ? b : other;
        const houseBill = b.chamber === 'House' ? b : other;
        pairs.push({ senate: senateBill, house: houseBill });
      }
    });

    return `
      <div class="space-y-4">
        <div class="bg-slate-900 border border-slate-800 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 class="text-base font-bold text-white">Bicameral Companion Bill Pairs (${pairs.length} Pairs · ${pairs.length * 2} Bills)</h2>
            <p class="text-xs text-slate-400 mt-0.5">Automatically matched across Senate and House versions within the same Congress.</p>
          </div>
        </div>

        ${pairs.length === 0 ? `<div class="p-8 text-center bg-slate-900 border border-slate-800 rounded-xl text-slate-400">No bicameral companion bill pairs in the selected Congress yet.</div>` : `
          <div class="space-y-3">
            ${pairs.map(p => `
              <div class="bg-slate-900 border border-slate-800 rounded-xl p-4">
                <div class="flex flex-wrap items-center justify-between gap-2 pb-3 mb-3 border-b border-slate-800">
                  <div>
                    <span class="text-xs font-semibold uppercase tracking-wider text-indigo-400">${escapeHtml(p.senate.congressOrd || '')} Congress · ${escapeHtml(p.senate.theme)}</span>
                    <h3 class="text-base font-bold text-white">${escapeHtml(p.senate.cleanTitle)}</h3>
                  </div>
                  <div class="text-xs font-mono bg-slate-800 px-3 py-1 rounded-full text-slate-300">
                    Combined Cosponsors: <strong class="text-white">${p.senate.cosponsorCount + p.house.cosponsorCount}</strong>
                  </div>
                </div>

                <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
                  ${[p.senate, p.house].map(b => `
                    <div onclick="openBillModal('${escapeJsArg(b.id)}')" class="cursor-pointer p-3.5 rounded-lg bg-slate-950/70 hover:bg-slate-800/70 border border-slate-800 transition">
                      <div class="flex items-center justify-between gap-2 mb-1.5">
                        <span class="px-2 py-0.5 rounded text-xs font-bold ${b.chamber === 'Senate' ? 'bg-amber-500/20 text-amber-300' : 'bg-blue-500/20 text-blue-300'}">${escapeHtml(b.chamber)}: ${escapeHtml(b.shortNumber)}</span>
                        <span class="px-2 py-0.5 rounded text-[11px] border ${STAGE_BADGES[b.stage.key]}">${escapeHtml(b.stage.label)}</span>
                      </div>
                      <div class="text-xs text-slate-300 mb-2">
                        Sponsor: <strong class="text-white">${escapeHtml(b.sponsor ? b.sponsor.displayName : 'Historical Record')}</strong>
                        ${b.sponsor ? partyBadge(b.sponsor.party, b.sponsor.state, b.sponsor.district) : ''}
                      </div>
                      <div class="flex items-center justify-between text-[11px] text-slate-400">
                        <span>Cosponsors: <strong class="text-slate-200">${b.cosponsorCount}</strong></span>
                        <span>${escapeHtml(b.latestActionDate || b.latestAction)}</span>
                      </div>
                    </div>
                  `).join('')}
                </div>
              </div>
            `).join('')}
          </div>
        `}
      </div>
    `;
  };
  window.renderLegislatorRows = function(legs) {
    if (!legs || legs.length === 0) {
      return `<div class="p-8 text-center text-slate-400">No legislators match your filter criteria.</div>`;
    }
    const meta = computeCongressMetadata(state.data.bills, state.congressFilter);
    const ord = ordinalSuffix(meta.latestCongress);
    return `
      <div class="overflow-x-auto">
        <table class="w-full text-left border-collapse text-sm">
          <thead>
            <tr class="border-b border-slate-800 text-xs uppercase text-slate-400 bg-slate-950/60">
              <th class="py-3 px-4">Rank</th>
              <th class="py-3 px-4">Lawmaker</th>
              <th class="py-3 px-4">Party / State</th>
              <th class="py-3 px-4">Chamber</th>
              <th class="py-3 px-4 text-center">Taiwan Caucus</th>
              <th class="py-3 px-4 text-center">Grade</th>
              <th class="py-3 px-4 text-center">Score</th>
              <th class="py-3 px-4 text-center">Sponsored</th>
              <th class="py-3 px-4 text-center">Cosponsored</th>
              <th class="py-3 px-4 text-center">Votes (Y/N)</th>
              <th class="py-3 px-4">Sponsored Bills (All)</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-800/70">
            ${legs.map((l, idx) => {
              const sBills = getLegSponsoredList(l);
              const yea = l.yeaVotes || 0;
              const nay = l.nayVotes || 0;
              const score = typeof l.annualizedScore === 'number' ? l.annualizedScore.toFixed(1) : '—';
              return `
                <tr onclick="openLegislatorModal('${escapeJsArg(l.id)}')" class="cursor-pointer hover:bg-slate-800/60 transition">
                  <td class="py-3 px-4 font-mono text-xs text-slate-500">#${idx + 1}</td>
                  <td class="py-3 px-4 font-semibold text-white hover:text-blue-400">${escapeHtml(l.displayName)}</td>
                  <td class="py-3 px-4">${partyBadge(l.party, l.state, l.district)}</td>
                  <td class="py-3 px-4 text-xs text-slate-300">${escapeHtml(l.chamber)}</td>
                  <td class="py-3 px-4 text-center text-xs">
                    ${l.caucusStatus === 'Co-Chair' ? `<span class="px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30 font-semibold">Co-Chair</span>` : (l.caucusStatus === 'Member' ? `<span class="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">Member</span>` : `<span class="text-slate-500">—</span>`)}
                  </td>
                  <td class="py-3 px-4 text-center">${gradeBadgeHtml(l.grade)}</td>
                  <td class="py-3 px-4 text-center font-mono text-xs ${Number(score) > 0 ? 'text-blue-300 font-semibold' : 'text-slate-500'}">${score}</td>
                  <td class="py-3 px-4 text-center font-mono ${l.sponsoredCount > 0 ? 'text-emerald-400 font-bold' : 'text-slate-500'}">${l.sponsoredCount}</td>
                  <td class="py-3 px-4 text-center font-mono ${l.cosponsoredCount > 0 ? 'text-blue-300' : 'text-slate-500'}">${l.cosponsoredCount}</td>
                  <td class="py-3 px-4 text-center font-mono text-xs">
                    <span class="text-emerald-400">${yea}Y</span> / <span class="${nay > 0 ? 'text-red-400 font-bold' : 'text-slate-500'}">${nay}N</span>
                  </td>
                  <td class="py-3 px-4">
                    ${sBills.length === 0 ? `<span class="text-xs text-slate-500 italic">${l.cosponsoredCount > 0 ? `${l.cosponsoredCount} cosponsored` : 'Click for advocacy asks'}</span>` : `
                      <div class="flex flex-wrap gap-1">
                        ${sBills.slice(0, 4).map(item => `
                          <span onclick="event.stopPropagation(); openBillModal('${escapeJsArg(formatLegSponsoredKey(item))}')" class="px-1.5 py-0.5 rounded text-[11px] bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 hover:bg-emerald-500/30">${escapeHtml(item.congress && item.congress < meta.latestCongress ? `[${ordinalSuffix(item.congress)}] ` : '')}${escapeHtml(formatLegSponsoredLabel(item))}</span>
                        `).join('')}
                        ${sBills.length > 4 ? `<span class="text-[11px] text-slate-500">+${sBills.length - 4} more</span>` : ''}
                      </div>
                    `}
                  </td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    `;
  };
  window.renderLegislatorsTab = function() {
    const legs = getFilteredLegislators();
    const states = ['ALL', ...new Set(state.data.legislators.map(l => l.state).filter(Boolean).sort())];
    const activeCount = state.data.legislators.filter(l => l.totalInvolvement > 0).length;
    const zeroCount = state.data.legislators.length - activeCount;

    return `
      <div class="space-y-4">
        ${window.renderAddressLookupCard()}
        <div class="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 class="text-base font-bold text-white">Congressional Support Scorecard & Constituent Lookup (${state.data.totalLegislators} Lawmakers)</h2>
              <p class="text-xs text-slate-400">Ranked by annualized Taiwan support score across sponsored bills, cosponsorships, roll call votes, and caucus membership (${activeCount} active · ${zeroCount} at 0 bills).</p>
            </div>
            <span id="legislators-count-badge" class="text-xs font-mono text-slate-300 bg-slate-950 border border-slate-800 px-3 py-1 rounded-full">Showing ${legs.length} of ${state.data.totalLegislators} lawmakers</span>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-12 gap-2.5 pt-1">
            <div class="sm:col-span-4">
              <input
                type="text"
                value="${escapeHtml(state.legSearch)}"
                oninput="state.legSearch = this.value; renderLegislatorTableOnly();"
                placeholder="Search by lawmaker name, state (e.g. WA, CA), or bill..."
                class="w-full bg-slate-950 border border-slate-700 rounded-lg px-3.5 py-2 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
              />
            </div>
            <div class="sm:col-span-2">
              <select onchange="state.legStateFilter = this.value; render();" class="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200">
                ${states.map(st => `<option value="${st}" ${state.legStateFilter === st ? 'selected' : ''}>${st === 'ALL' ? 'All States' : 'State: ' + st}</option>`).join('')}
              </select>
            </div>
            <div class="sm:col-span-2">
              <select onchange="state.legChamberFilter = this.value; render();" class="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200">
                <option value="ALL" ${state.legChamberFilter === 'ALL' ? 'selected' : ''}>Both Chambers</option>
                <option value="Senate" ${state.legChamberFilter === 'Senate' ? 'selected' : ''}>Senate</option>
                <option value="House" ${state.legChamberFilter === 'House' ? 'selected' : ''}>House</option>
              </select>
            </div>
            <div class="sm:col-span-2">
              <select onchange="state.legPartyFilter = this.value; render();" class="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200">
                <option value="ALL" ${state.legPartyFilter === 'ALL' ? 'selected' : ''}>All Parties</option>
                <option value="R" ${state.legPartyFilter === 'R' ? 'selected' : ''}>Republican (R)</option>
                <option value="D" ${state.legPartyFilter === 'D' ? 'selected' : ''}>Democratic (D)</option>
                <option value="I" ${state.legPartyFilter === 'I' ? 'selected' : ''}>Independent (I)</option>
              </select>
            </div>
            <div class="sm:col-span-2">
              <select onchange="state.legGradeFilter = this.value; render();" class="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200">
                <option value="ALL" ${state.legGradeFilter === 'ALL' ? 'selected' : ''}>All Grades</option>
                <option value="A" ${state.legGradeFilter === 'A' ? 'selected' : ''}>Grade A</option>
                <option value="B" ${state.legGradeFilter === 'B' ? 'selected' : ''}>Grade B</option>
                <option value="C" ${state.legGradeFilter === 'C' ? 'selected' : ''}>Grade C</option>
                <option value="D" ${state.legGradeFilter === 'D' ? 'selected' : ''}>Grade D</option>
                <option value="F" ${state.legGradeFilter === 'F' ? 'selected' : ''}>Grade F</option>
              </select>
            </div>
          </div>

          <div class="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800/80 text-xs">
            <div class="flex flex-wrap items-center gap-2">
              <span class="text-slate-400">Caucus:</span>
              <button onclick="state.legCaucusFilter = 'ALL'; render();" class="px-2.5 py-1 rounded-full transition ${state.legCaucusFilter === 'ALL' ? 'bg-blue-600 text-white font-medium' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'}">All Members</button>
              <button onclick="state.legCaucusFilter = 'MEMBER'; render();" class="px-2.5 py-1 rounded-full transition ${state.legCaucusFilter === 'MEMBER' ? 'bg-emerald-600 text-white font-medium' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'}">Taiwan Caucus</button>
              <button onclick="state.legCaucusFilter = 'NON_MEMBER'; render();" class="px-2.5 py-1 rounded-full transition ${state.legCaucusFilter === 'NON_MEMBER' ? 'bg-amber-600 text-white font-medium' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'}">Non-Caucus</button>
            </div>
            <div class="flex flex-wrap items-center gap-2">
              <span class="text-slate-400">Activity:</span>
              <button onclick="state.legActivityFilter = 'ALL'; render();" class="px-2.5 py-1 rounded-full transition ${state.legActivityFilter === 'ALL' ? 'bg-blue-600 text-white font-medium' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'}">All (${state.data.totalLegislators})</button>
              <button onclick="state.legActivityFilter = 'ACTIVE'; render();" class="px-2.5 py-1 rounded-full transition ${state.legActivityFilter === 'ACTIVE' ? 'bg-blue-600 text-white font-medium' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'}">1+ Bills (${activeCount})</button>
              <button onclick="state.legActivityFilter = 'ZERO'; render();" class="px-2.5 py-1 rounded-full transition ${state.legActivityFilter === 'ZERO' ? 'bg-blue-600 text-white font-medium' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'}">0 Bills (${zeroCount})</button>
            </div>
          </div>
        </div>

        <div id="legislators-table-container" class="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden">
          ${window.renderLegislatorRows(legs)}
        </div>
      </div>
    `;
  };

  window.renderLegislatorTableOnly = function() {
    const legs = getFilteredLegislators();
    const container = document.getElementById('legislators-table-container');
    if (container) container.innerHTML = window.renderLegislatorRows(legs);
    const badge = document.getElementById('legislators-count-badge');
    if (badge && state.data) {
      badge.textContent = `Showing ${legs.length} of ${state.data.totalLegislators} lawmakers`;
    }
  };
  window.renderDashboardTab = function() {
    const bills = getCongressScopedBills();
    const stages = [
      { key: 'committee', label: 'In Committee', color: 'bg-slate-500' },
      { key: 'calendar', label: 'Committee Reported / Senate Calendar', color: 'bg-amber-500' },
      { key: 'passed_chamber', label: 'Passed 1st Chamber / Held at Desk', color: 'bg-sky-500' },
      { key: 'to_president', label: 'Presented to President', color: 'bg-orange-500' },
      { key: 'enacted', label: 'Enacted (Public Law)', color: 'bg-emerald-500' }
    ];

    const themeCounts = {};
    bills.forEach(b => { themeCounts[b.theme] = (themeCounts[b.theme] || 0) + 1; });
    const topBills = [...bills].sort((a, b) => b.cosponsorCount - a.cosponsorCount).slice(0, 8);
    const totalCount = bills.length || 1;

    const stateScores = {};
    state.data.legislators.forEach(l => {
      if (!l.state) return;
      if (!stateScores[l.state]) stateScores[l.state] = { bills: 0, count: 0 };
      stateScores[l.state].bills += l.totalInvolvement;
      stateScores[l.state].count += 1;
    });
    const topStates = Object.entries(stateScores)
      .sort((a, b) => b[1].bills - a[1].bills)
      .slice(0, 10);

    return `
      <div class="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div class="bg-slate-900 border border-slate-800 rounded-xl p-5">
          <h3 class="text-sm font-bold uppercase tracking-wider text-slate-300 mb-1">Legislative Pipeline Progression</h3>
          <p class="text-xs text-slate-400 mb-4">Click any stage to filter bills in the Explorer.</p>
          <div class="space-y-3.5">
            ${stages.map(s => {
              const matched = bills.filter(b => b.stage.key === s.key);
              const pct = Math.round((matched.length / totalCount) * 100);
              return `
                <div onclick="state.stageFilter = '${s.key}'; state.activeTab = 'explorer'; render();" class="cursor-pointer group">
                  <div class="flex justify-between text-xs mb-1">
                    <span class="font-semibold text-slate-200 group-hover:text-blue-400 transition">${escapeHtml(s.label)}</span>
                    <span class="font-mono text-slate-400">${matched.length} bills (${pct}%)</span>
                  </div>
                  <div class="w-full h-3 bg-slate-800 rounded-full overflow-hidden">
                    <div style="width:${Math.max(pct, 4)}%" class="${s.color} h-full rounded-full"></div>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </div>

        <div class="bg-slate-900 border border-slate-800 rounded-xl p-5">
          <h3 class="text-sm font-bold uppercase tracking-wider text-slate-300 mb-1">Bills by Strategic Policy Theme</h3>
          <p class="text-xs text-slate-400 mb-4">Click any policy category to filter bills.</p>
          <div class="space-y-3">
            ${Object.entries(themeCounts).sort((a, b) => b[1] - a[1]).map(([theme, count]) => {
              const pct = Math.round((count / totalCount) * 100);
              return `
                <div onclick="state.themeFilter = '${escapeJsArg(theme)}'; state.activeTab = 'explorer'; render();" class="cursor-pointer group">
                  <div class="flex justify-between text-xs mb-1">
                    <span class="font-medium text-slate-200 group-hover:text-blue-400">${escapeHtml(theme)}</span>
                    <span class="font-mono text-slate-400">${count} bills (${pct}%)</span>
                  </div>
                  <div class="w-full h-2.5 bg-slate-800 rounded-full overflow-hidden">
                    <div style="width:${pct}%" class="bg-indigo-500 h-full rounded-full"></div>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </div>

        <div class="bg-slate-900 border border-slate-800 rounded-xl p-5">
          <h3 class="text-sm font-bold uppercase tracking-wider text-slate-300 mb-3">Highest Cosponsor Momentum</h3>
          <div class="space-y-2.5">
            ${topBills.map(b => {
              const maxC = (topBills[0] && topBills[0].cosponsorCount) || 1;
              const w = Math.max(Math.round((b.cosponsorCount / maxC) * 100), 4);
              return `
                <div onclick="openBillModal('${escapeJsArg(b.id)}')" class="cursor-pointer group">
                  <div class="flex justify-between text-xs mb-1">
                    <span class="text-slate-200 group-hover:text-blue-400 truncate max-w-[75%]"><strong>${escapeHtml(b.shortNumber)}</strong> — ${escapeHtml(b.cleanTitle)}</span>
                    <span class="font-mono text-slate-300">${b.cosponsorCount} cosponsors</span>
                  </div>
                  <div class="w-full h-2 bg-slate-800 rounded-full overflow-hidden">
                    <div style="width:${w}%" class="bg-gradient-to-r from-indigo-500 via-blue-500 to-emerald-500 h-full"></div>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </div>

        <div class="bg-slate-900 border border-slate-800 rounded-xl p-5">
          <h3 class="text-sm font-bold uppercase tracking-wider text-slate-300 mb-1">Most Active State Delegations</h3>
          <p class="text-xs text-slate-400 mb-3">Total sponsorships & cosponsorships across all ${bills.length} tracked bills by state.</p>
          <div class="grid grid-cols-2 gap-2.5">
            ${topStates.map(([st, info], i) => `
              <div onclick="state.legStateFilter = '${escapeJsArg(st)}'; state.activeTab = 'legislators'; render();" class="cursor-pointer p-2.5 rounded-lg bg-slate-950/60 hover:bg-slate-800 border border-slate-800 flex items-center justify-between transition">
                <div class="flex items-center gap-2">
                  <span class="text-xs font-mono text-slate-500">#${i + 1}</span>
                  <span class="font-bold text-sm text-white">${escapeHtml(st)}</span>
                </div>
                <span class="text-xs font-mono text-blue-400">${info.bills} actions</span>
              </div>
            `).join('')}
          </div>
        </div>
      </div>
    `;
  };
  const origCloseModal = window.closeModal;
  window.closeModal = function() {
    state.openModalBillId = null;
    if (typeof origCloseModal === 'function') {
      origCloseModal();
    } else {
      const m = document.getElementById('modal-backdrop');
      if (m) m.classList.add('hidden');
    }
  };

  window.openBillModal = function(billKey) {
    if (!state.data) return;
    const bill = (state.data.billsById && state.data.billsById[billKey]) ||
      state.data.bills.find(b => b.id === billKey || b.shortNumber === billKey);
    if (!bill) return;
    state.openModalBillId = bill.id;
    if (!bill.summaryLoaded && bill.congress) {
      ensureSummariesForCongress(bill.congress);
    }
    const companion = (bill.companionId || bill.companionBill)
      ? state.data.bills.find(b => b.id === bill.companionId || (b.congress === bill.congress && b.shortNumber === bill.companionBill))
      : null;
    const modal = document.getElementById('modal-backdrop');
    const content = document.getElementById('modal-content');
    const modalSummary = bill.summary || (bill.summaryLoaded ? 'No CRS summary available.' : 'Loading full CRS summary...');

    const steps = [
      { step: 1, label: 'Introduced & In Committee' },
      { step: 2, label: 'Committee Reported / Calendar' },
      { step: 3, label: 'Passed 1st Chamber / Desk' },
      { step: 4, label: 'Presented to President' },
      { step: 5, label: 'Enacted (Public Law)' }
    ];

    content.innerHTML = `
      <div class="px-6 py-4 bg-slate-800/80 border-b border-slate-700 flex items-start justify-between gap-4">
        <div>
          <div class="flex flex-wrap items-center gap-2 mb-1.5">
            <span class="px-2.5 py-0.5 rounded-md text-xs font-bold bg-blue-600 text-white">${escapeHtml(bill.billNumber)}</span>
            <span class="px-2.5 py-0.5 rounded text-xs font-medium border ${STAGE_BADGES[bill.stage.key]}">${escapeHtml(bill.stage.label)}</span>
            <span class="px-2.5 py-0.5 rounded text-xs bg-slate-700/80 text-slate-300">${escapeHtml(bill.theme)}</span>
            ${(bill.houseRollCall || bill.senateRollCall) ? `<span class="px-2.5 py-0.5 rounded text-xs bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">Recorded Roll Call Vote</span>` : ''}
          </div>
          <h2 class="text-lg font-bold text-white leading-snug">${escapeHtml(bill.title)}</h2>
        </div>
        <button onclick="closeModal()" class="text-slate-400 hover:text-white p-1.5 rounded-lg hover:bg-slate-700/60 transition">✕</button>
      </div>

      <div class="p-6 overflow-y-auto custom-scroll space-y-5 text-sm">
        <div class="bg-slate-800/50 border border-slate-700/70 rounded-lg p-4">
          <div class="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-3">Legislative Progress Pipeline</div>
          <div class="grid grid-cols-2 sm:grid-cols-5 gap-2">
            ${steps.map(s => {
              const active = bill.stage.step >= s.step;
              const current = bill.stage.step === s.step;
              return `
                <div class="flex flex-col">
                  <div class="h-2 rounded-full mb-2 ${active ? (bill.stage.step === 5 ? 'bg-emerald-500' : (bill.stage.step === 4 ? 'bg-orange-500' : 'bg-blue-500')) : 'bg-slate-700'}"></div>
                  <span class="text-xs ${current ? 'text-white font-semibold' : (active ? 'text-slate-300' : 'text-slate-500')}">${s.step}. ${escapeHtml(s.label)}</span>
                </div>
              `;
            }).join('')}
          </div>
          <div class="mt-3 pt-3 border-t border-slate-700/60 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-300">
            <div><span class="text-slate-400">Latest Action${bill.latestActionDate ? ` (${escapeHtml(bill.latestActionDate)})` : ''}:</span> ${escapeHtml(bill.latestAction)}</div>
            <div class="font-mono text-slate-400">${bill.dateIntroduced ? `Introduced: ${escapeHtml(bill.dateIntroduced)} · ` : ''}${bill.daysPending > 0 ? `${bill.daysPending} days pending` : `${escapeHtml(bill.congressOrd || '')} Congress`}</div>
          </div>
        </div>

        <div>
          <h3 class="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-1.5">Summary & Policy Impact</h3>
          <p class="text-slate-200 leading-relaxed bg-slate-800/30 border border-slate-800 rounded-lg p-3.5">${escapeHtml(modalSummary)}</p>
        </div>

        ${companion ? `
          <div class="bg-indigo-950/30 border border-indigo-500/30 rounded-lg p-3.5 flex items-center justify-between gap-4">
            <div>
              <div class="text-xs font-semibold text-indigo-300 uppercase tracking-wider">Bicameral Companion Bill (${escapeHtml(companion.chamber)})</div>
              <div class="text-sm font-semibold text-white mt-0.5">${escapeHtml(companion.billNumber)} — ${escapeHtml(companion.title)}</div>
              <div class="text-xs text-slate-400 mt-0.5">Sponsor: ${escapeHtml(companion.sponsor ? companion.sponsor.displayName : 'N/A')} · ${companion.cosponsorCount} cosponsors · Stage: ${escapeHtml(companion.stage.label)}</div>
            </div>
            <button onclick="openBillModal('${escapeJsArg(companion.id)}')" class="shrink-0 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium transition">
              Inspect ${escapeHtml(companion.shortNumber)} →
            </button>
          </div>
        ` : ''}

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div class="bg-slate-800/40 border border-slate-700/60 rounded-lg p-3.5">
            <div class="text-xs text-slate-400 uppercase font-semibold mb-1.5">Primary Sponsor</div>
            ${bill.sponsor && bill.sponsor.id ? `
              <div class="flex items-center justify-between gap-2">
                <button onclick="openLegislatorModal('${escapeJsArg(bill.sponsor.id)}')" class="text-left font-semibold text-white hover:text-blue-400 transition">
                  ${escapeHtml(bill.sponsor.displayName)}
                </button>
                ${partyBadge(bill.sponsor.party, bill.sponsor.state, bill.sponsor.district)}
              </div>
            ` : (bill.sponsor ? `
              <div class="flex items-center justify-between gap-2">
                <div class="flex items-center gap-2">
                  <span class="font-semibold text-slate-200">${escapeHtml(bill.sponsor.displayName)}</span>
                  <span class="px-1.5 py-0.5 rounded text-[10px] bg-slate-700 text-slate-300">Former</span>
                </div>
                ${partyBadge(bill.sponsor.party, bill.sponsor.state, bill.sponsor.district)}
              </div>
            ` : `<span class="text-slate-400 text-xs">Historical benchmark bill (${escapeHtml(bill.congressOrd || '')} Congress)</span>`)}
          </div>

          <div class="bg-slate-800/40 border border-slate-700/60 rounded-lg p-3.5">
            <div class="text-xs text-slate-400 uppercase font-semibold mb-1.5">Support & Roll Call Votes</div>
            <div class="flex flex-wrap items-center gap-2 text-xs">
              <span class="px-2.5 py-1 rounded bg-slate-900 text-slate-200 font-semibold">${bill.cosponsorCount} Cosponsors</span>
              ${bill.houseRollCall ? `<span class="px-2.5 py-1 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-mono">House Roll Call: ${escapeHtml(bill.houseRollCall)}</span>` : ''}
              ${bill.senateRollCall ? `<span class="px-2.5 py-1 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 font-mono">Senate Roll Call: ${escapeHtml(bill.senateRollCall)}</span>` : ''}
            </div>
            <div class="text-[11px] text-slate-400 mt-1.5">View full cosponsor & roll call vote details on Congress.gov.</div>
          </div>
        </div>
      </div>

      <div class="px-6 py-3.5 bg-slate-800/90 border-t border-slate-700 flex flex-wrap items-center justify-between gap-3 text-xs">
        <span class="text-slate-400">${bill.dateIntroduced ? `Introduced: ${escapeHtml(bill.dateIntroduced)}` : `${escapeHtml(bill.congressOrd || '')} Congress`}${bill.daysPending > 0 ? ` · ${bill.daysPending} days pending` : ''}</span>
        <a href="${escapeHtml(bill.link)}" target="_blank" rel="noopener" class="px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-medium transition">
          View on Congress.gov ↗
        </a>
      </div>
    `;
    modal.classList.remove('hidden');
  };
  window.openLegislatorModal = function(legId) {
    if (!state.data) return;
    const leg = state.data.legislators.find(l => l.id === legId);
    if (!leg) return;
    const modal = document.getElementById('modal-backdrop');
    const content = document.getElementById('modal-content');

    const sponsoredIds = new Set(getLegSponsoredList(leg).map(formatLegSponsoredKey));
    const sponsored = getLegSponsoredList(leg).map(item => {
      const k = formatLegSponsoredKey(item);
      return state.data.bills.find(b => b.id === k || b.shortNumber === k);
    }).filter(Boolean);

    const scoped = getCongressScopedBills();
    const opportunities = scoped
      .filter(b => b.chamber === leg.chamber && !sponsoredIds.has(b.id) && !sponsoredIds.has(b.shortNumber))
      .sort((a, b) => b.cosponsorCount - a.cosponsorCount)
      .slice(0, 8);

    const yea = leg.yeaVotes || 0;
    const nay = leg.nayVotes || 0;
    const score = typeof leg.annualizedScore === 'number' ? leg.annualizedScore.toFixed(2) : 'N/A';
    const rawSc = typeof leg.rawScore === 'number' ? leg.rawScore : 'N/A';

    content.innerHTML = `
      <div class="px-6 py-4 bg-slate-800/80 border-b border-slate-700 flex items-start justify-between gap-4">
        <div>
          <div class="flex flex-wrap items-center gap-2 mb-1">
            ${partyBadge(leg.party, leg.state, leg.district)}
            <span class="px-2 py-0.5 rounded text-xs bg-slate-700 text-slate-300">${escapeHtml(leg.chamber)}</span>
            ${leg.grade && leg.grade !== 'N/A' ? `<span class="text-xs text-slate-300">Grade: ${gradeBadgeHtml(leg.grade)}</span>` : ''}
            ${leg.caucusStatus && leg.caucusStatus !== 'No' ? `<span class="px-2 py-0.5 rounded text-xs bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">Taiwan Caucus: ${escapeHtml(leg.caucusStatus)}</span>` : ''}
          </div>
          <h2 class="text-lg font-bold text-white">${escapeHtml(leg.displayName)}</h2>
          <p class="text-xs text-slate-400 mt-0.5">Annualized Score: <strong class="text-blue-300">${score}</strong> · Raw Score: <strong class="text-white">${rawSc}</strong>${leg.yearsInOffice ? ` · Years in Office: ${leg.yearsInOffice}` : ''}</p>
        </div>
        <button onclick="closeModal()" class="text-slate-400 hover:text-white p-1.5 rounded-lg hover:bg-slate-700/60 transition">✕</button>
      </div>

      <div class="p-6 overflow-y-auto custom-scroll space-y-5 text-sm">
        <div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div class="bg-slate-800/50 border border-slate-700/70 rounded-lg p-3">
            <div class="text-[11px] text-slate-400 uppercase">Sponsored</div>
            <div class="text-xl font-bold text-emerald-400 mt-0.5">${leg.sponsoredCount}</div>
          </div>
          <div class="bg-slate-800/50 border border-slate-700/70 rounded-lg p-3">
            <div class="text-[11px] text-slate-400 uppercase">Cosponsored</div>
            <div class="text-xl font-bold text-blue-400 mt-0.5">${leg.cosponsoredCount}</div>
          </div>
          <div class="bg-slate-800/50 border border-slate-700/70 rounded-lg p-3">
            <div class="text-[11px] text-slate-400 uppercase">Pro-Taiwan Votes</div>
            <div class="text-xl font-bold text-white mt-0.5">${yea} Yea / ${nay} Nay</div>
          </div>
          <div class="bg-slate-800/50 border border-slate-700/70 rounded-lg p-3">
            <div class="text-[11px] text-slate-400 uppercase">Taiwan Caucus</div>
            <div class="text-base font-bold text-slate-200 mt-1">${escapeHtml(leg.caucusStatus || 'No')}</div>
          </div>
        </div>

        ${sponsored.length > 0 ? `
          <div>
            <h3 class="text-xs font-semibold uppercase tracking-wider text-emerald-400 mb-2">Primary Sponsored Bills (${sponsored.length})</h3>
            <div class="space-y-2">
              ${sponsored.map(b => `
                <div onclick="openBillModal('${escapeJsArg(b.id)}')" class="cursor-pointer p-3 rounded-lg bg-slate-800/60 hover:bg-slate-800 border border-slate-700 flex items-center justify-between gap-3 transition">
                  <div>
                    <div class="font-semibold text-white text-xs">${escapeHtml(b.billNumber)} — ${escapeHtml(b.title)}</div>
                    <div class="text-[11px] text-slate-400 mt-0.5">${escapeHtml(b.stage.label)} · ${b.cosponsorCount} cosponsors</div>
                  </div>
                  <span class="text-xs text-blue-400 shrink-0">View →</span>
                </div>
              `).join('')}
            </div>
          </div>
        ` : ''}

        <div class="bg-amber-500/5 border border-amber-500/20 rounded-lg p-4">
          <div class="text-xs font-semibold uppercase tracking-wider text-amber-300 mb-1">Advocacy Ask: Priority ${escapeHtml(leg.chamber)} Legislation</div>
          <p class="text-xs text-slate-400 mb-3">Key bills in ${escapeHtml(leg.displayName)}'s chamber to request cosponsorship or floor support:</p>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
            ${opportunities.map(b => `
              <div onclick="openBillModal('${escapeJsArg(b.id)}')" class="cursor-pointer p-2.5 rounded-lg bg-slate-900/80 hover:bg-slate-800 border border-slate-700/70 transition">
                <div class="flex items-center justify-between">
                  <span class="font-semibold text-xs text-amber-300">${escapeHtml(b.shortNumber)}</span>
                  <span class="text-[11px] text-slate-400">${b.cosponsorCount} cosponsors</span>
                </div>
                <div class="text-xs text-slate-200 truncate mt-0.5">${escapeHtml(b.cleanTitle)}</div>
              </div>
            `).join('')}
          </div>
        </div>
      </div>
    `;
    modal.classList.remove('hidden');
  };
  window.exportFilteredCsv = function() {
    const bills = getFilteredBills();
    const headers = [
      'Congress', 'Bill Number', 'Title', 'Chamber', 'Stage', 'Theme',
      'Sponsor', 'Cosponsor Count', 'House Roll Call', 'Senate Roll Call',
      'Date Introduced', 'Days Pending', 'Latest Action Date', 'Latest Action', 'Congress.gov Link'
    ];
    const rows = bills.map(b => [
      b.congress || '', b.shortNumber, b.title, b.chamber, b.stage.label, b.theme,
      b.sponsor ? b.sponsor.raw : '', b.cosponsorCount, b.houseRollCall || '', b.senateRollCall || '',
      b.dateIntroduced, b.daysPending, b.latestActionDate, b.latestAction, b.link
    ]);
    const csv = [headers, ...rows]
      .map(r => r.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(','))
      .join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'congressional_taiwan_support_tracker_bills.csv';
    a.click();
  };
  window.render = function() {
    const app = document.getElementById("app");
    if (!app) return;
    if (state.initialLoading) {
      app.innerHTML = '<div class="bg-slate-900 border border-slate-800 rounded-2xl p-12 text-center text-slate-300 font-medium">Loading live Congressional Taiwan Support Tracker data...</div>';
      return;
    }
    const d = state.data;
    if (!d) {
      app.innerHTML = '<div class="p-12 text-center text-slate-400">Unable to load dataset.</div>';
      return;
    }

    const scopedBills = getCongressScopedBills();
    const meta = computeCongressMetadata(d.bills, state.congressFilter);
    document.title = `${meta.congressOrd} Congressional Taiwan Support Tracker`;

    const senateCount = scopedBills.filter(b => b.chamber === "Senate").length;
    const houseCount = scopedBills.filter(b => b.chamber === "House").length;
    const enactedCount = scopedBills.filter(b => b.stage.key === "enacted").length;
    const toPresidentBills = scopedBills.filter(b => b.stage.key === "to_president");
    const toPresidentCount = toPresidentBills.length;
    const passedFirst = scopedBills.filter(b => b.stage.key === "passed_chamber").length;

    const caucusCoChairs = d.legislators.filter(l => l.caucusStatus === "Co-Chair").length;
    const caucusMembers = d.legislators.filter(l => l.caucusStatus === "Member").length;
    const caucusTotal = caucusCoChairs + caucusMembers;
    const caucusPct = d.totalLegislators ? Math.round((caucusTotal / d.totalLegislators) * 100) : 0;

    const seenComp = new Set();
    let companionPairs = 0;
    scopedBills.forEach(b => {
      const targetId = b.companionId || b.companionBill;
      if (targetId && !seenComp.has(b.id)) {
        const other = scopedBills.find(x => x.id === targetId || (x.congress === b.congress && x.shortNumber === b.companionBill));
        if (other && !seenComp.has(other.id)) {
          seenComp.add(b.id);
          seenComp.add(other.id);
          companionPairs += 1;
        }
      }
    });

    const gradeA = d.legislators.filter(l => l.grade === "A").length;
    const gradeB = d.legislators.filter(l => l.grade === "B").length;

    const isAll = state.congressFilter === "ALL";
    const oldestC = meta.allCongresses.length ? meta.allCongresses[meta.allCongresses.length - 1] : meta.latestCongress;
    const allYears = `${1789 + (oldestC - 1) * 2}–${1789 + (meta.latestCongress - 1) * 2 + 1}`;
    const billsScopeShort = isAll && meta.allCongresses.length > 1
      ? `${ordinalSuffix(oldestC)}–${ordinalSuffix(meta.latestCongress)}`
      : meta.congressOrd;
    const billsScopeYears = isAll && meta.allCongresses.length > 1
      ? allYears
      : congressYears(meta.activeCongress);
    const currentCongOrd = ordinalSuffix(meta.latestCongress);
    let toPresidentSubtitle = 'None awaiting signature';
    if (toPresidentCount > 0) {
      toPresidentSubtitle = toPresidentBills.slice(0, 3).map(b => isAll ? b.billNumber : b.shortNumber).join(' · ');
      if (toPresidentCount > 3) toPresidentSubtitle += ` (+${toPresidentCount - 3} more)`;
    }
    const congCounts = {};
    d.bills.forEach(b => {
      if (b.congress) congCounts[b.congress] = (congCounts[b.congress] || 0) + 1;
    });
    app.innerHTML = `
      <div class="bg-slate-900 border border-slate-800 rounded-2xl p-5 shadow-lg">
        <div class="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div>
            <div class="flex flex-wrap items-center gap-2 mb-1.5">
              <span class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                <span class="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
                Live Legislative Tracker
              </span>
              <span class="px-2.5 py-0.5 rounded-full text-xs font-semibold font-mono bg-blue-500/15 text-blue-300 border border-blue-500/30">${escapeHtml(meta.congressBanner)}</span>
            </div>
            <h1 class="text-2xl sm:text-3xl font-extrabold text-white tracking-tight">Congressional Taiwan Support Tracker</h1>
            <p class="text-xs sm:text-sm text-slate-400 mt-1">
              Real-time legislative tracking, lawmaker support grades, bicameral companion bill analysis, and constituent address lookup.
            </p>
          </div>

          <div class="flex flex-wrap items-center gap-2.5">
            <select
              onchange="onCongressFilterChange(this.value);"
              aria-label="Filter tracked Congress"
              class="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs font-medium text-slate-200 focus:outline-none focus:border-blue-500"
            >
              <option value="CURRENT" ${state.congressFilter === 'CURRENT' ? 'selected' : ''}>Current: ${escapeHtml(currentCongOrd)} (${congressYears(meta.latestCongress)}) · ${congCounts[meta.latestCongress] || 0}</option>
              <option value="ALL" ${state.congressFilter === 'ALL' ? 'selected' : ''}>All Congresses (${allYears}) · ${d.bills.length}</option>
              ${meta.allCongresses.map(c => `<option value="${c}" ${String(state.congressFilter) === String(c) ? 'selected' : ''}>${ordinalSuffix(c)} (${congressYears(c)}) · ${congCounts[c] || 0}</option>`).join('')}
            </select>
            <button
              onclick="exportFilteredCsv()"
              class="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-medium transition"
            >
              ↓ Export CSV
            </button>
          </div>
        </div>

        <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 mt-5 pt-5 border-t border-slate-800">
          <div class="bg-slate-950/60 border border-slate-800/80 rounded-xl p-3">
            <div class="flex items-center justify-between gap-1 text-xs text-slate-400">
              <span>${escapeHtml(billsScopeShort)} Congress Bills</span>
              <span class="text-[10px] font-mono text-slate-500">${escapeHtml(billsScopeYears)}</span>
            </div>
            <div class="text-2xl font-extrabold text-white mt-0.5">${scopedBills.length}</div>
            <div class="text-[11px] text-slate-500 mt-0.5">${senateCount} Senate · ${houseCount} House${!isAll && d.totalBills > scopedBills.length ? ` · ${d.totalBills} archive` : ''}</div>
          </div>
          <div class="bg-slate-950/60 border border-slate-800/80 rounded-xl p-3">
            <div class="text-xs text-slate-400">${escapeHtml(billsScopeShort)} Enacted & Passed</div>
            <div class="text-2xl font-extrabold text-emerald-400 mt-0.5">${enactedCount} ${enactedCount === 1 ? 'Law' : 'Laws'} <span class="text-sm font-normal text-sky-400">+ ${passedFirst} Passed 1st</span></div>
            <div class="text-[11px] text-slate-500 mt-0.5">${escapeHtml(meta.enactedSubtitle)}</div>
          </div>
          <div
            onclick="state.stageFilter = 'to_president'; state.activeTab = 'explorer'; state.billsDisplayLimit = 60; render();"
            title="Click to filter bills presented to the President"
            class="cursor-pointer transition bg-slate-950/60 border rounded-xl p-3 ${toPresidentCount > 0 ? 'border-orange-500/35 hover:border-orange-400/60' : 'border-slate-800/80 hover:border-slate-700'} ${state.activeTab === 'explorer' && state.stageFilter === 'to_president' ? 'ring-1 ring-orange-400/70' : ''}"
          >
            <div class="text-xs text-slate-400">Presented to President</div>
            <div class="text-2xl font-extrabold text-orange-400 mt-0.5">${toPresidentCount} <span class="text-sm font-normal text-slate-400">${toPresidentCount === 1 ? 'Bill' : 'Bills'}</span></div>
            <div class="text-[11px] text-slate-500 mt-0.5 truncate" title="${escapeHtml(toPresidentSubtitle)}">${escapeHtml(toPresidentSubtitle)}</div>
          </div>
          <div class="bg-slate-950/60 border border-slate-800/80 rounded-xl p-3">
            <div class="text-xs text-slate-400">${escapeHtml(currentCongOrd)} Taiwan Caucus</div>
            <div class="text-2xl font-extrabold text-purple-400 mt-0.5">${caucusTotal} <span class="text-sm font-normal text-slate-400">(${caucusPct}%)</span></div>
            <div class="text-[11px] text-slate-500 mt-0.5">${caucusCoChairs} Co-Chairs · ${caucusMembers} Members (sitting)</div>
          </div>
          <div class="bg-slate-950/60 border border-slate-800/80 rounded-xl p-3">
            <div class="text-xs text-slate-400">${escapeHtml(billsScopeShort)} Companion Pairs</div>
            <div class="text-2xl font-extrabold text-indigo-400 mt-0.5">${companionPairs} <span class="text-sm font-normal text-slate-400">pairs</span></div>
            <div class="text-[11px] text-slate-500 mt-0.5">${companionPairs * 2} matched Senate & House bills</div>
          </div>
          <div class="bg-slate-950/60 border border-slate-800/80 rounded-xl p-3">
            <div class="text-xs text-slate-400">${escapeHtml(currentCongOrd)} Sitting Roster</div>
            <div class="text-2xl font-extrabold text-blue-400 mt-0.5">${d.totalLegislators} <span class="text-xs font-normal text-slate-400">(${d.activeLegislatorsCount || 0} active)</span></div>
            <div class="text-[11px] text-slate-500 mt-0.5">${gradeA} Grade A · ${gradeB} Grade B (all-time score)</div>
          </div>
        </div>
      </div>
      <div class="flex flex-wrap items-center gap-2 border-b border-slate-800 pb-3">
        ${[
          { id: 'explorer', label: `Bill Explorer (${scopedBills.length})` },
          { id: 'companions', label: `Bicameral Companion Pairs (${companionPairs})` },
          { id: 'legislators', label: `Legislator Scorecard & Lookup (${d.totalLegislators})` },
          { id: 'dashboard', label: 'Analytics & Pipeline Dashboard' }
        ].map(t => `
          <button
            onclick="state.activeTab = '${t.id}'; render();"
            class="px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold transition ${state.activeTab === t.id ? 'bg-blue-600 text-white shadow' : 'bg-slate-900 text-slate-400 hover:text-white hover:bg-slate-800 border border-slate-800'}"
          >${escapeHtml(t.label)}</button>
        `).join('')}
      </div>

      <div>
        ${state.activeTab === 'explorer' ? renderExplorerTab() : ''}
        ${state.activeTab === 'companions' ? renderCompanionsTab() : ''}
        ${state.activeTab === 'legislators' ? renderLegislatorsTab() : ''}
        ${state.activeTab === 'dashboard' ? renderDashboardTab() : ''}
      </div>
    `;
  };

  render();
  window.syncFromGoogleSheet();
  setInterval(() => window.syncFromGoogleSheet(), 5 * 60 * 1000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') window.syncFromGoogleSheet();
  });
});
