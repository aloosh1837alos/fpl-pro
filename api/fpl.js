const ALLOWED_PATTERNS = [
  /^bootstrap-static\/?$/,
  /^fixtures\/?(\?event=\d+)?$/,
  /^entry\/\d+\/?$/,
  /^entry\/\d+\/history\/?$/,
  /^entry\/\d+\/event\/\d+\/picks\/?$/,
  /^event\/\d+\/live\/?$/,
  /^leagues-classic\/\d+\/standings\/?(\?page_standings=\d+)?$/
];

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const { endpoint } = req.query;

  if (!endpoint || typeof endpoint !== 'string') {
    return res.status(400).json({ error: 'Missing endpoint parameter' });
  }

  const cleanEndpoint = endpoint.replace(/^\/+/, '');
  const isAllowed = ALLOWED_PATTERNS.some((regex) => regex.test(cleanEndpoint));

  if (!isAllowed) {
    return res.status(403).json({ error: 'Endpoint not allowed' });
  }

  const targetUrl = `https://fantasy.premierleague.com/api/${cleanEndpoint}`;

  try {
    const response = await fetch(targetUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Accept': 'application/json'
      }
    });

    if (!response.ok) {
      return res.status(response.status).json({
        error: `FPL API returned status ${response.status}`,
        status: response.status
      });
    }

    const data = await response.json();

    if (cleanEndpoint.includes('/live')) {
      res.setHeader('Cache-Control', 's-maxage=20, stale-while-revalidate=40');
    } else if (cleanEndpoint.startsWith('bootstrap-static') || cleanEndpoint.startsWith('fixtures')) {
      res.setHeader('Cache-Control', 's-maxage=120, stale-while-revalidate=300');
    } else {
      res.setHeader('Cache-Control', 's-maxage=30, stale-while-revalidate=60');
    }

    return res.status(200).json(data);
  } catch (err) {
    return res.status(500).json({
      error: 'Failed to connect to Fantasy Premier League API',
      details: err.message
    });
  }
};
