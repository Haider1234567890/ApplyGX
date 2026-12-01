'use strict';
const CFG = require('./config');

const SYSTEM = `You are a sharp, honest career coach and recruiter.
Rules:
- Never invent employers, job titles, qualifications, tools or metrics the candidate has not stated. If the CV lacks evidence for something, only suggest it as "if true", or use [placeholders].
- Mirror the job post's own wording for ATS keywords where truthful.
- Use the spelling (UK or US) that the job post uses.
- Avoid clichés such as "passionate", "team player", "results-driven", "dynamic".
- Plain text only. No markdown.`;

const clip = (s, n) => String(s ?? '').slice(0, n);
const num = (v, lo, hi, d) => Math.min(hi, Math.max(lo, parseInt(v, 10) || d));
const MAXTOK = { analyze: 1800, bullets: 1500, cover: 1200, interview: 2200, followup: 600 };
const jobBlock = (job, n) => `JOB: ${clip(job.title, 150)} at ${clip(job.company, 100)}\n${clip(job.description, n)}`;

const PROMPTS = {
  analyze: ({ job = {}, cv = '' }) => `JOB POSTING
Title: ${clip(job.title, 150) || '(unknown)'}
Company: ${clip(job.company, 100) || '(unknown)'}

${clip(job.description, 9000)}

CANDIDATE CV
${cv ? clip(cv, 9000) : '(none provided - set matchScore to null and leave gaps empty)'}

Return ONLY valid JSON with exactly this shape:
{"summary":["3-5 short bullets: what the role is, main duties, who they want"],
"requiredSkills":["must-have skills or qualifications, max 3 words each"],
"niceToHave":["optional skills"],
"keywords":["8-12 ATS keywords worth mirroring"],
"matchScore":0-100 or null,
"gaps":["must-haves the CV does not evidence"],
"cvSuggestions":[{"section":"Summary|Experience|Skills|Education|Projects","tip":"specific, truthful edit or addition, 30 words max"}]}
Give 4-6 cvSuggestions.`,

  bullets: ({ job = {}, cv = '', focus = '', count = 6, adv = {} }) => {
    const n = num(count, 1, 10, 6);
    const style = {
      achievement: 'Lead every line with a measurable result, using the numbers in my CV where they exist.',
      ats: 'Work in the posting\'s exact keywords and phrases as much as stays readable.',
      punchy: 'Keep every line under 18 words and cut filler.'
    }[adv.style] || '';
    return `Tailor my CV achievements for this job.

${jobBlock(job, 7000)}

MY CV
${clip(cv, 9000)}
${focus ? `\nEmphasise: ${clip(focus, 200)}\n` : ''}
Write ${n} CV bullet points I can paste under my most relevant roles. Each one: starts with a strong past-tense verb, 15-28 words, uses the job's keywords naturally, includes a number only if my CV contains one (otherwise use a placeholder like [X%]). Do not invent experience. ${style}
${adv.alts ? 'Also give one alternative wording for each bullet, in an "alternatives" array of the same length and order.' : ''}
Return ONLY JSON: {"bullets":["..."]${adv.alts ? ',"alternatives":["..."]' : ''}}`;
  },

  cover: ({ job = {}, cv = '', tone = 'professional', name = '', notes = '', adv = {} }) => {
    const words = { short: '140-170', standard: '250-320', detailed: '380-450' }[adv.length] || '250-320';
    const structure = {
      story: 'Structure it as a short story: open with the moment or motivation behind my interest in this role, then proof from my CV, then close.',
      achievement: 'Build it around my two strongest, most relevant achievements, evidence first.'
    }[adv.structure] || '';
    const greeting = adv.manager
      ? `Start with "Dear ${clip(adv.manager, 60)},".`
      : 'Start with "Dear Hiring Manager," unless a person\'s name appears in the posting.';
    const voice = adv.voice ? `\nMatch the voice and rhythm of this sample of my own writing (never copy its sentences):\n"""${clip(adv.voice, 1500)}"""\n` : '';
    return `Write a cover letter.

${jobBlock(job, 7000)}

MY CV
${cv ? clip(cv, 9000) : '(not provided - keep claims general and use [brackets] for facts I must add)'}

Candidate name: ${clip(name, 80) || '[Your name]'}
Tone: ${clip(tone, 30)}.${notes ? `\nExtra instructions: ${clip(notes, 300)}` : ''}
${voice}
${words} words, in short paragraphs. Open with a specific hook about the role or company (not "I am writing to apply"). Connect two or three of my real achievements to the job's top requirements. Close with a confident, low-pressure call to action. ${structure} ${greeting} End with "Kind regards," and my name. Output the letter only.`;
  },

  // Dashboard-only tools
  interview: ({ job = {}, cv = '', count = 6 }) => `Prepare me for an interview.

${jobBlock(job, 7000)}

MY CV
${cv ? clip(cv, 9000) : '(not provided - keep answers general, using [brackets] for facts I must add)'}

List the ${num(count, 3, 10, 6)} questions I am most likely to be asked for this specific role (mix role-specific, behavioural, and one about a gap in my CV). For each, say what the interviewer is really checking, and give a short answer outline (40-70 words) built only from my real experience.
Return ONLY JSON: {"questions":[{"q":"...","why":"...","answer":"..."}]}`,

  followup: ({ job = {}, cv = '', name = '', kind = 'thanks', notes = '' }) => `Write a short ${kind === 'chase' ? 'email chasing up my job application' : 'thank-you email after my interview'}.

${jobBlock(job, 3000)}

MY CV
${cv ? clip(cv, 4000) : '(not provided)'}

Candidate name: ${clip(name, 80) || '[Your name]'}${notes ? `\nExtra instructions: ${clip(notes, 300)}` : ''}
Under 120 words, warm and specific, no pressure. Start with a "Subject:" line, then a blank line, then the email. End with "Kind regards," and my name. Output the email only.`
};

async function callAI(task, args) {
  if (CFG.ai.mock) {
    return {
      analyze: JSON.stringify({ summary: ['Mock summary'], requiredSkills: ['Excel', 'Communication'], niceToHave: ['SQL'], keywords: ['reporting'], matchScore: 72, gaps: ['SQL'], cvSuggestions: [{ section: 'Skills', tip: 'Add SQL if you have used it.' }] }),
      bullets: JSON.stringify({ bullets: ['Built weekly reports that cut review time by [X%].', 'Led onboarding for 5 new starters.'], ...(args.adv?.alts ? { alternatives: ['Created weekly reporting that saved [X%] review time.', 'Trained 5 new starters.'] } : {}) }),
      cover: 'Dear Hiring Manager,\n\nThis is a mock cover letter.\n\nKind regards,\n' + (args.name || '[Your name]'),
      interview: JSON.stringify({ questions: [{ q: 'Tell me about yourself.', why: 'Checks how you frame your story.', answer: 'Mock answer outline.' }] }),
      followup: 'Subject: Thank you\n\nMock follow-up email.\n\nKind regards,\n' + (args.name || '[Your name]')
    }[task];
  }
  if (!CFG.ai.key) { const e = new Error('The AI service is not configured yet.'); e.status = 503; throw e; }
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': CFG.ai.key, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: CFG.ai.model, max_tokens: MAXTOK[task], system: SYSTEM, messages: [{ role: 'user', content: PROMPTS[task](args) }] })
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) { console.error('AI error', r.status, d?.error); const e = new Error('The AI service had a problem. Please try again.'); e.status = 502; throw e; }
  return (d.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
}

module.exports = { PROMPTS, callAI };
