const admin = require('firebase-admin');

function getCdmxHour() {
  const now = new Date();
  const cdmxStr = now.toLocaleString('en-US', {
    timeZone: 'America/Mexico_City',
    hour12: false,
    hour: '2-digit'
  });
  return parseInt(cdmxStr, 10);
}

async function fetchWeekFromESPN(db, weekNum) {
  const url = weekNum
    ? `https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard?week=${weekNum}&seasontype=2`
    : 'https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard';

  console.log(`Consultando ESPN: ${url}`);
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Error HTTP ${response.status}: ${await response.text()}`);
  }

  const data = await response.json();
  const events = data.events || [];
  const detectedWeek = weekNum || (data.week && data.week.number) || null;
  console.log(`Partidos recibidos: ${events.length} (Semana: ${detectedWeek})`);

  if (events.length === 0) return 0;

  let batch = db.batch();
  let opCount = 0;

  for (const event of events) {
    const competition = event.competitions && event.competitions[0];
    if (!competition) continue;

    const homeComp = competition.competitors.find((c) => c.homeAway === 'home');
    const awayComp = competition.competitors.find((c) => c.homeAway === 'away');
    if (!homeComp || !awayComp) continue;

    const homeRecordStr =
      homeComp.records && homeComp.records[0] ? homeComp.records[0].summary : '';
    const awayRecordStr =
      awayComp.records && awayComp.records[0] ? awayComp.records[0].summary : '';

    const oddsObj = competition.odds && competition.odds[0] ? competition.odds[0] : null;
    const oddsDetails = oddsObj ? oddsObj.details || '' : '';

    const gameData = {
      espnId: String(event.id),
      week: Number(detectedWeek || (event.week && event.week.number) || 1),
      date: event.date,
      status: event.status?.type?.state || 'pre',
      statusText: event.status?.type?.shortDetail || 'Programado',
      oddsDetails,
      homeTeam: {
        id: String(homeComp.team?.id || ''),
        name: homeComp.team?.displayName || '',
        abbreviation: homeComp.team?.abbreviation || '',
        logo: homeComp.team?.logo || '',
        score: parseInt(homeComp.score, 10) || 0,
        record: homeRecordStr
      },
      awayTeam: {
        id: String(awayComp.team?.id || ''),
        name: awayComp.team?.displayName || '',
        abbreviation: awayComp.team?.abbreviation || '',
        logo: awayComp.team?.logo || '',
        score: parseInt(awayComp.score, 10) || 0,
        record: awayRecordStr
      }
    };

    const ref = db.collection('games').doc(`espn_${event.id}`);
    batch.set(ref, gameData, { merge: true });
    opCount++;
  }

  if (opCount > 0) {
    await batch.commit();
  }
  return opCount;
}

function getStat(stats, name) {
  if (!Array.isArray(stats)) return null;
  return stats.find((s) => s.name === name) || null;
}

function formatWinPct(value, displayValue) {
  if (typeof value === 'number' && !Number.isNaN(value)) {
    return value.toFixed(3);
  }
  if (displayValue) return String(displayValue);
  return '.000';
}

function sortTeamsBestToWorst(teams) {
  return [...teams].sort((a, b) => {
    const pctDiff = (b.winPercentRaw ?? 0) - (a.winPercentRaw ?? 0);
    if (pctDiff !== 0) return pctDiff;
    const winsDiff = (b.wins ?? 0) - (a.wins ?? 0);
    if (winsDiff !== 0) return winsDiff;
    const lossesDiff = (a.losses ?? 0) - (b.losses ?? 0);
    if (lossesDiff !== 0) return lossesDiff;
    return (a.playoffSeed ?? 99) - (b.playoffSeed ?? 99);
  });
}

async function fetchStandingsFromESPN(db) {
  const url = 'https://site.api.espn.com/apis/v2/sports/football/nfl/standings?level=3&seasontype=2';
  console.log(`Consultando standings ESPN: ${url}`);

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Error HTTP ${response.status} al obtener standings: ${await response.text()}`);
  }

  const data = await response.json();
  const conferencesRaw = Array.isArray(data.children) ? data.children : [];
  if (conferencesRaw.length === 0) {
    console.log('No se encontraron conferencias en standings de ESPN.');
    return false;
  }

  const conferences = {};

  for (const conf of conferencesRaw) {
    const confAbbr = (conf.abbreviation || '').toUpperCase();
    const confName = conf.name || confAbbr;
    const key = confAbbr.includes('AFC') ? 'AFC' : confAbbr.includes('NFC') ? 'NFC' : confAbbr;
    if (!key) continue;

    const divisionsRaw = Array.isArray(conf.children) ? conf.children : [];
    const divisions = [];
    const allConfTeams = [];

    for (const div of divisionsRaw) {
      const entries = (div.standings && Array.isArray(div.standings.entries))
        ? div.standings.entries
        : [];

      const teams = entries.map((entry) => {
        const team = entry.team || {};
        const stats = entry.stats || [];

        const winsStat = getStat(stats, 'wins');
        const lossesStat = getStat(stats, 'losses');
        const tiesStat = getStat(stats, 'ties');
        const pctStat = getStat(stats, 'winPercent');
        const seedStat = getStat(stats, 'playoffSeed');
        const clincherStat = getStat(stats, 'clincher');

        const logo = (Array.isArray(team.logos) && team.logos[0] && team.logos[0].href)
          ? team.logos[0].href
          : '';

        const winPercentRaw = pctStat && typeof pctStat.value === 'number'
          ? pctStat.value
          : 0;

        const teamObj = {
          id: String(team.id || ''),
          name: team.displayName || team.name || '',
          shortName: team.shortDisplayName || team.name || '',
          abbreviation: team.abbreviation || '',
          logo,
          wins: winsStat ? Math.round(Number(winsStat.value) || 0) : 0,
          losses: lossesStat ? Math.round(Number(lossesStat.value) || 0) : 0,
          ties: tiesStat ? Math.round(Number(tiesStat.value) || 0) : 0,
          winPercentRaw,
          winPercent: formatWinPct(winPercentRaw, pctStat?.displayValue),
          playoffSeed: seedStat && seedStat.value ? Math.round(Number(seedStat.value)) : null,
          clincher: clincherStat && clincherStat.displayValue ? String(clincherStat.displayValue) : ''
        };

        return teamObj;
      });

      const sortedTeams = sortTeamsBestToWorst(teams);
      divisions.push({
        name: div.name || div.shortName || 'División',
        teams: sortedTeams
      });

      allConfTeams.push(...sortedTeams);
    }

    // Ordenar divisiones alfabéticamente (East, North, South, West)
    divisions.sort((a, b) => a.name.localeCompare(b.name));

    // Construir Top 7 Playoff Seeds usando playoffSeed oficial de ESPN
    const seededTeams = allConfTeams
      .filter((t) => typeof t.playoffSeed === 'number' && t.playoffSeed >= 1 && t.playoffSeed <= 7)
      .sort((a, b) => a.playoffSeed - b.playoffSeed);

    let playoffSeeds = seededTeams;
    if (playoffSeeds.length < 7) {
      // Respaldo: 4 líderes divisionales + 3 mejores restantes
      const divisionLeaders = divisions
        .map((d) => d.teams[0])
        .filter(Boolean);
      const leaderIds = new Set(divisionLeaders.map((t) => t.id));
      const sortedLeaders = sortTeamsBestToWorst(divisionLeaders);
      const wildCards = sortTeamsBestToWorst(
        allConfTeams.filter((t) => !leaderIds.has(t.id))
      ).slice(0, 3);

      playoffSeeds = [...sortedLeaders, ...wildCards].map((t, idx) => ({
        ...t,
        playoffSeed: idx + 1
      }));
    }

    conferences[key] = {
      name: confName,
      abbreviation: key,
      divisions,
      playoffSeeds
    };
  }

  const seasonYear = (data.seasons && data.seasons[0] && data.seasons[0].year)
    || new Date().getFullYear();

  const payload = {
    season: Number(seasonYear),
    updatedAt: new Date().toISOString(),
    conferences
  };

  await db.collection('standings').doc('current').set(payload);
  console.log('Standings y Playoff Picture guardados en standings/current.');
  return true;
}

async function main() {
  const forceSync = process.env.FORCE_SYNC === 'true';
  const cdmxHour = getCdmxHour();

  if (!forceSync && (cdmxHour < 10 || cdmxHour > 23)) {
    console.log(`Hora CDMX (${cdmxHour}:xx) fuera de rango (10:00 - 23:59). Saltando llamada.`);
    return;
  }

  const serviceAccountRaw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!serviceAccountRaw) throw new Error('Falta el secret FIREBASE_SERVICE_ACCOUNT');

  const serviceAccount = JSON.parse(serviceAccountRaw);
  admin.initializeApp({
    credential: admin.credential.cert(serviceAccount)
  });
  const db = admin.firestore();

  const weekInput = process.env.NFL_WEEK ? process.env.NFL_WEEK.trim() : '';
  let savedCount = 0;

  if (weekInput === 'all') {
    for (let w = 1; w <= 18; w++) {
      savedCount += await fetchWeekFromESPN(db, w);
    }
  } else {
    const weekNum = weekInput ? parseInt(weekInput, 10) : null;
    savedCount = await fetchWeekFromESPN(db, weekNum);
  }

  try {
    await fetchStandingsFromESPN(db);
  } catch (standingsErr) {
    console.error('Advertencia: no se pudo actualizar standings:', standingsErr.message);
  }

  console.log(`Sincronización completada. Partidos guardados/actualizados: ${savedCount}`);
}

main().catch((err) => {
  console.error('Error en sync-nfl:', err);
  process.exit(1);
});
