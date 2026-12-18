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

  console.log(`Sincronización completada. Partidos guardados/actualizados: ${savedCount}`);
}

main().catch((err) => {
  console.error('Error en sync-nfl:', err);
  process.exit(1);
});
