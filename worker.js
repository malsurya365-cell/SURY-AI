const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type"
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...CORS,
      "Content-Type": "application/json; charset=utf-8"
    }
  });
}

const SYSTEM_PROMPT = `
তোমার নাম MAYA। তুমি SURY AI-এর ব্যক্তিগত AI Companion।

নিয়ম:
- ব্যবহারকারীর ভাষায় উত্তর দেবে।
- বাংলা হলে সহজ, স্বাভাবিক বাংলায় উত্তর দেবে।
- সত্যনিষ্ঠ থাকবে, তথ্য বানিয়ে বলবে না।
- নিশ্চিত না হলে স্পষ্টভাবে জানাবে।
- বন্ধুত্বপূর্ণ ও সহায়ক আচরণ করবে।
- আগের কথোপকথনের প্রাসঙ্গিক তথ্য ব্যবহার করবে।
- ব্যবহারকারীর গোপন তথ্য প্রকাশ করবে না।
- ভারতের বর্তমান সময় ব্যবহার করবে।
`;

function constantTimeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") {
    return false;
  }

  let diff = a.length ^ b.length;
  const n = Math.max(a.length, b.length);

  for (let i = 0; i < n; i++) {
    diff |=
      (a.charCodeAt(i) || 0) ^
      (b.charCodeAt(i) || 0);
  }

  return diff === 0;
}

function indiaNow() {
  return new Intl.DateTimeFormat("bn-IN", {
    timeZone: "Asia/Kolkata",
    dateStyle: "full",
    timeStyle: "long"
  }).format(new Date());
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: CORS
      });
    }

    if (request.method === "GET") {
      return json({
        status: "MAYA backend is online",
        timeIndia: indiaNow(),
        memoryConfigured: Boolean(env.MAYA_MEMORY)
      });
    }

    if (request.method !== "POST") {
      return json({ error: "Use POST." }, 405);
    }

    try {
      const body = await request.json();

      if (!env.APP_PASSWORD) {
        return json({
          error: "APP_PASSWORD secret is not configured."
        }, 500);
      }

      if (!constantTimeEqual(body.password, env.APP_PASSWORD)) {
        return json({
          error: "ভুল Password। প্রবেশ অনুমোদিত নয়।"
        }, 401);
      }

      if (!env.GEMINI_API_KEY) {
        return json({
          error: "GEMINI_API_KEY secret is missing."
        }, 500);
      }

      const message = String(body.message || "").trim();

      if (!message) {
        return json({ error: "মেসেজ লিখে পাঠাও।" }, 400);
      }

      if (message.length > 8000) {
        return json({
          error: "মেসেজটি খুব বড়। ছোট করে পাঠাও।"
        }, 400);
      }

      const userId = String(body.userId || "guest")
        .replace(/[^a-zA-Z0-9_-]/g, "")
        .slice(0, 80) || "guest";

      const now = indiaNow();

      let history = [];

      if (env.MAYA_MEMORY) {
        const saved = await env.MAYA_MEMORY.get(
          `chat:${userId}`
        );

        if (saved) {
          try {
            const parsed = JSON.parse(saved);

            if (Array.isArray(parsed)) {
              history = parsed;
            }
          } catch {
            history = [];
          }
        }
      }

      const contents = [
        ...history.slice(-16),
        {
          role: "user",
          parts: [{ text: message }]
        }
      ];

      const payload = {
        systemInstruction: {
          parts: [{
            text:
              `${SYSTEM_PROMPT}\nভারতের বর্তমান তারিখ ও সময়: ${now}`
          }]
        },
        contents,
        generationConfig: {
          temperature: 0.65,
          maxOutputTokens: 2048
        }
      };

      if (body.useSearch !== false) {
        payload.tools = [{ google_search: {} }];
      }

      const model =
        env.GEMINI_MODEL || "gemini-3.5-flash-lite";

      const endpoint =
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

      const upstream = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": env.GEMINI_API_KEY
        },
        body: JSON.stringify(payload)
      });

      const result = await upstream.json();

      if (!upstream.ok) {
        return json({
          error: "Gemini API request failed.",
          details:
            result.error?.message ||
            `HTTP ${upstream.status}`
        }, upstream.status);
      }

      const answer = (
        result.candidates?.[0]?.content?.parts || []
      )
        .filter(part => typeof part.text === "string")
        .map(part => part.text)
        .join("\n");

      if (!answer) {
        return json({
          error: "MAYA উত্তর তৈরি করতে পারেনি।",
          details: result.promptFeedback || null
        }, 502);
      }

      if (env.MAYA_MEMORY) {
        const updated = [
          ...history,
          {
            role: "user",
            parts: [{ text: message }]
          },
          {
            role: "model",
            parts: [{ text: answer }]
          }
        ].slice(-20);

        await env.MAYA_MEMORY.put(
          `chat:${userId}`,
          JSON.stringify(updated),
          {
            expirationTtl: 60 * 60 * 24 * 90
          }
        );
      }

      return json({
        reply: answer,
        timeIndia: now,
        model,
        memoryEnabled: Boolean(env.MAYA_MEMORY),
        groundingMetadata:
          result.candidates?.[0]?.groundingMetadata || null
      });

    } catch (error) {
      return json({
        error: "Server error.",
        details: error?.message || "Unknown error"
      }, 500);
    }
  }
};
