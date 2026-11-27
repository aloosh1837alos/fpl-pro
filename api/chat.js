module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const { provider, apiKey, model, messages, systemPrompt } = req.body || {};

    if (!apiKey) return res.status(400).json({ error: 'يرجى إدخال مفتاح API في الإعدادات أولاً.' });

    if (provider === 'gemini') {
      const targetModel = model || 'gemini-2.5-flash';
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(targetModel)}:generateContent?key=${encodeURIComponent(apiKey)}`;

      const contents = (messages || []).map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }]
      }));

      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: systemPrompt ? { parts: [{ text: systemPrompt }] } : undefined,
          contents
        })
      });

      const data = await response.json();
      if (!response.ok) {
        return res.status(response.status).json({ error: data?.error?.message || 'خطأ من Gemini API' });
      }
      const reply = data?.candidates?.[0]?.content?.parts?.[0]?.text || 'لم يتم استلام رد.';
      return res.status(200).json({ reply });
    }

    // Default: OpenRouter
    const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
        'HTTP-Referer': 'https://fpl-pro-mu.vercel.app',
        'X-Title': 'FPL Pro Advisor'
      },
      body: JSON.stringify({
        model: model || 'google/gemini-2.5-flash',
        messages: [
          ...(systemPrompt ? [{ role: 'system', content: systemPrompt }] : []),
          ...(messages || [])
        ]
      })
    });

    const data = await response.json();
    if (!response.ok) {
      return res.status(response.status).json({ error: data?.error?.message || 'خطأ من OpenRouter API' });
    }
    const reply = data?.choices?.[0]?.message?.content || 'لم يتم استلام رد.';
    return res.status(200).json({ reply });
  } catch (err) {
    return res.status(500).json({ error: 'فشل الاتصال بالخادم: ' + err.message });
  }
};
