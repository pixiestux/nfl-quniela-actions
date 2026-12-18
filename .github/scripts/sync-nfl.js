const admin = require('firebase-admin');

// Mapa de abreviaturas estándar NFL para mantener consistencia con pickedTeam en Firestore
const NFL_ABBR = {
  'Arizona Cardinals': 'ARI',
  'Atlanta Falcons': 'ATL',
  'Baltimore Ravens': 'BAL',
  'Buffalo Bills': 'BUF',
  'Carolina Panthers': 'CAR',
  'Chicago Bears': 'CHI',
  'Cincinnati Bengals': 'CIN',
  'Cleveland Browns': 'CLE',
  'Dallas Cowboys': 'DAL',
  'Denver Broncos': 'DEN',
  'Detroit Lions': 'DET',
  'Green Bay Packers': 'GB',
  'Houston Texans': 'HOU',
  'Indianapolis Colts': 'IND',
  'Jacksonville Jaguars': 'JAX',
  'Kansas City Chiefs': 'KC',
  'Las Vegas Raiders': 'LV',
  'Los Angeles Chargers': 'LAC',
  'Los Angeles Rams': 'LAR',
  'Miami Dolphins': 'MIA',
  'Minnesota Vikings': 'MIN',
  'New England Patriots': 'NE',
  'New Orleans Saints': 'NO',
  'New York Giants': 'NYG',
  'New York Jets': 'NYJ',
  'Philadelphia Eagles': 'PHI',
  'Pittsburgh Steelers': 'PIT',
  'San Francisco 49ers': 'SF',
  'Seattle Seahawks': 'SEA',
  'Tampa Bay Buccaneers': 'TB',
  'Tennessee Titans': 'TEN',
  'Washington Commanders': 'WAS'
};

function getCdmxHour() {
  const now = new Date();
  const cdmxStr = now.toLocaleString('en-US', {
    timeZone: 'America/Mexico_City',
    hour12: false,
    hour: '2-digit'
  });
  return parseInt(cdmxStr, 10);
}

function mapStatus(shortStatus, timer) {
  const s = (shortStatus || '').toUpperCase();
  if (['FT', 'AOT', 'POST'].includes(s)) {
    return {
      status: 'post',
      statusText: s === 'AOT' ? 'FINAL / OT' : 'FINAL'
    };
  }
  if (['Q1', 'Q2', 'HT', 'Q3', 'Q4', 'OT', 'LIVE'].includes(s)) {
    if (s === 'HT') return { status: 'in', statusText: 'Medio Tiempo' };
    return {
      status: 'in',
      statusText: timer ? `${s} · ${timer}` : s
    };
  }
  return {
    status: 'pre',
    statusText: 'Programado'
  };
}

function parseWeek(weekStr) {
  if (!weekStr) return null;
  const match = String(weekStr).match(/\d+/);
  return match ? parseInt(match[0], 10) : null;
}

function getAbbreviation(team) {
  if (team.code) return team.code;
  if (NFL_ABBR[team.name]) return NFL_ABBR[team.name];
  return (team.name || 'NFL').slice(0, 3).toUpperCase();
}

async function main() {
  const forceSync = process.env.FORCE_SYNC === 'true';
  const cdmxHour = getCdmxHour();

  if (!forceSync && (cdmxHour < 10 || cdmxHour > 23)) {
    console.log(`Hora CDMX (${cdmxHour}:xx) fuera de rango (10:00 - 23:59). Saltando llamada.`);
    return;
  }

  const apiKey = process.env.API_SPORTS_KEY;
  const serviceAccountRaw = process.env.FIREBASE_SERVICE_ACCOUNT;
  const season = process.env.NFL_SEASON || '2026';

  if (!apiKey) throw new Error('Falta el secret API_SPORTS_KEY');
  if (!serviceAccountRaw) throw new Error('Falta el secret FIREBASE_SERVICE_ACCOUNT');

  const serviceAccount = JSON.parse(serviceAccountRaw);
  admin.initializeApp({
    credential: admin.credential.cert(serviceAccount)
  });
  const db = admin.firestore();

  const url = `https://v1.american-football.api-sports.io/games?league=1&season=${season}`;
  console.log(`Consultando API-Sports: ${url}`);

  const response = await fetch(url, {
    headers: {
      'x-apisports-key': apiKey
    }
  });

  if (!response.ok) {
    throw new Error(`Error HTTP ${response.status}: ${await response.text()}`);
  }

  const data = await response.json();
  if (data.errors && Object.keys(data.errors).length > 0) {
    throw new Error(`Error de API-Sports: ${JSON.stringify(data.errors)}`);
  }

  const games = data.response || [];
  console.log(`Partidos recibidos: ${games.length}`);

  let batch = db.batch();
  let opCount = 0;
  let savedCount = 0;

  for (const item of games) {
    const game = item.game || {};
    const stage = (game.stage || '').toLowerCase();
    // Filtrar solo temporada regular (semanas 1..18) si aplica
    if (stage && !stage.includes('regular')) continue;

    const weekNum = parseWeek(game.week);
    if (!weekNum || weekNum < 1 || weekNum > 18) continue;

    const home = item.teams?.home || {};
    const away = item.teams?.away || {};
    const homeScore = item.scores?.home?.total ?? 0;
    const awayScore = item.scores?.away?.total ?? 0;

    const { status, statusText } = mapStatus(game.status?.short, game.status?.timer);
    const timestamp = game.date?.timestamp
      ? new Date(game.date.timestamp * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z')
      : new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

    const gameId = `apifb_${game.id}`;
    const gameData = {
      espnId: String(game.id),
      week: weekNum,
      date: timestamp,
      status,
      statusText,
      oddsDetails: '',
      homeTeam: {
        id: String(home.id || ''),
        name: home.name || '',
        abbreviation: getAbbreviation(home),
        logo: home.logo || '',
        score: Number(homeScore) || 0,
        record: ''
      },
      awayTeam: {
        id: String(away.id || ''),
        name: away.name || '',
        abbreviation: getAbbreviation(away),
        logo: away.logo || '',
        score: Number(awayScore) || 0,
        record: ''
      }
    };

    const ref = db.collection('games').doc(gameId);
    batch.set(ref, gameData, { merge: true });
    opCount++;
    savedCount++;

    if (opCount === 450) {
      await batch.commit();
      batch = db.batch();
      opCount = 0;
    }
  }

  if (opCount > 0) {
    await batch.commit();
  }

  console.log(`Sincronización completada. Partidos guardados/actualizados: ${savedCount}`);
}

main().catch((err) => {
  console.error('Error en sync-nfl:', err);
  process.exit(1);
});
