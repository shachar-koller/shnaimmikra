import { expect } from '@playwright/test';
import { checkedReadings } from './fixtures.js';

export async function mockAccount(page, { failDelete = false, delayedWrite = false, initialRows, initialProfile, initialPlaces = [] } = {}) {
  const userId = '11111111-1111-4111-8111-111111111111';
  const requests = [];
  let profile = { israel: false, commentary: 'onkelos', ...initialProfile };
  // The counters the database keeps with triggers.
  let progressRevision = 1, placesRevision = 1, places = initialPlaces, offline = false;
  let rows = initialRows || [{ year: 5786, parsha_id: 'Bereshit', ...checkedReadings('mikra1', 'mikra2', 'rashi') }];
  await page.route('**/auth/v1/**', async route => {
    requests.push({ method: route.request().method(), url: route.request().url() });
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: userId, email: 'reader@example.com', app_metadata: {}, user_metadata: {}, aud: 'authenticated' }) });
  });
  await page.route('**/rest/v1/**', async route => {
    const request = route.request();
    requests.push({ method: request.method(), url: request.url() });
    const url = new URL(request.url());
    if (offline) { await route.abort(); return; }
    if (url.pathname.endsWith('/reader_places')) {
      if (request.method() !== 'GET') {
        for (const { age_ms: age, ...sent } of request.postDataJSON()) {
          const row = { ...sent, read_at_ms: Date.now() - age };
          const current = places.find(p => p.year === row.year && p.parsha_id === row.parsha_id);
          if (current && current.read_at_ms - 15000 > row.read_at_ms) continue;
          places = [...places.filter(p => p !== current), { commentary: null, ...current, ...row }];
          placesRevision += 1;
        }
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(request.method() === 'GET' ? places : {}) });
      return;
    }
    if (url.pathname.endsWith('/profiles')) {
      if (request.method() !== 'GET') profile = { ...profile, ...request.postDataJSON() };
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(request.method() === 'GET' ? { ...profile, progress_revision: progressRevision, places_revision: placesRevision } : {}) });
    } else if (request.method() === 'GET') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(rows) });
    } else if (request.method() === 'DELETE') {
      if (!failDelete) {
        progressRevision += 1;
        const year = url.searchParams.get('year')?.slice(3);
        const parshaId = url.searchParams.get('parsha_id')?.slice(3);
        rows = rows.filter(row => (year && row.year !== Number(year)) || (parshaId && row.parsha_id !== parshaId));
      }
      await route.fulfill({ status: failDelete ? 500 : 204, body: failDelete ? JSON.stringify({ message: 'Test failure' }) : '' });
    } else {
      if (delayedWrite) await new Promise(resolve => setTimeout(resolve, 250));
      const incoming = request.postDataJSON();
      progressRevision += 1;
      for (const row of Array.isArray(incoming) ? incoming : [incoming]) {
        const current = rows.find(r => r.year === row.year && r.parsha_id === row.parsha_id);
        rows = rows.filter(r => r !== current);
        rows.push({ ...current, ...row });
      }
      await route.fulfill({ status: 201, contentType: 'application/json', body: '{}' });
    }
  });
  const token = [Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url'), Buffer.from(JSON.stringify({ exp: 4102444800, sub: userId })).toString('base64url'), Buffer.from('test-signature').toString('base64url')].join('.');
  await page.evaluate(async token => {
    const supabase = await (await import('/src/auth.js')).getClient();
    const { error } = await supabase.auth.setSession({ access_token: token, refresh_token: 'test-refresh' });
    if (error) throw error;
  }, token);
  await expect(page.locator('#announcement')).toContainText('Progress synced');
  return { requests, getRows: () => rows, getProfile: () => profile, getPlaces: () => places,
    /** Another device changed progress. */
    addRow: row => { rows = [...rows, row]; progressRevision += 1; },
    /** Another device read here. */
    setPlace: row => { places = [...places.filter(p => p.year !== row.year || p.parsha_id !== row.parsha_id), row]; placesRevision += 1; },
    setOffline: value => { offline = value; },
    setProfile: patch => { profile = { ...profile, ...patch }; } };
}

