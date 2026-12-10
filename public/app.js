(function () {
  const state = { assistants: [], current: null, conversations: {}, lastReply: '' };

  const el = (id) => document.getElementById(id);
  const list = el('assistant-list');
  const messages = el('messages');
  const form = el('composer');
  const input = el('input');
  const send = el('send');
  const copyLast = el('copy-last');

  const errors = {
    not_active: 'Your access is not active any more.',
    signed_out: 'You have been signed out.',
    too_many_messages: 'You have sent a lot of messages this hour. Please wait a little and try again.',
    message_too_long: 'That message is too long. Please shorten it.',
    conversation_too_long: 'This conversation is very long. Please start a new conversation.',
    ai_unavailable: 'The assistant is having trouble right now. Please try again shortly.',
    assistant_unavailable: 'This assistant is not available right now. Please try again shortly.',
    access_check_unavailable: 'The access check is temporarily unavailable. Please try again in a minute.',
  };

  async function api(path, body) {
    const res = await fetch(path, body
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : {});
    if (res.status === 401) { window.location.href = '/login?reason=expired'; throw new Error('signed_out'); }
    if (res.status === 403) { window.location.href = '/login?reason=inactive'; throw new Error('not_active'); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'error');
    return data;
  }

  function addMessage(role, text) {
    const div = document.createElement('div');
    div.className = `message ${role}`;
    div.textContent = text; // textContent, never innerHTML: replies are shown as plain text
    messages.appendChild(div);
    return div;
  }

  // Bring a message into view. Works whether the page or the message list is
  // the thing that scrolls (it differs between computers and phones).
  function reveal(div, where) {
    div.scrollIntoView({ block: where, behavior: 'smooth' });
  }

  function renderConversation() {
    messages.innerHTML = '';
    const convo = state.conversations[state.current.id];
    let last = null;
    for (const m of convo.turns) last = addMessage(m.role, m.text);
    if (last) reveal(last, 'end');
    copyLast.hidden = !convo.turns.some((t) => t.role === 'assistant');
  }

  function selectAssistant(a) {
    state.current = a;
    if (!state.conversations[a.id]) state.conversations[a.id] = { id: null, turns: [] };
    el('assistant-name').textContent = a.name;
    el('assistant-description').textContent = a.description;
    form.hidden = false;
    el('new-chat').hidden = false;
    for (const li of list.querySelectorAll('button')) {
      li.setAttribute('aria-current', li.dataset.id === a.id ? 'true' : 'false');
    }
    renderConversation();
    input.focus();
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text || !state.current) return;
    const a = state.current;
    const convo = state.conversations[a.id];
    convo.turns.push({ role: 'user', text });
    addMessage('user', text);
    input.value = '';
    send.disabled = true;
    const thinking = addMessage('assistant pending', 'Thinking…');
    reveal(thinking, 'end');
    try {
      const data = await api('/api/chat', { assistantId: a.id, conversationId: convo.id, message: text });
      convo.id = data.conversationId;
      convo.turns.push({ role: 'assistant', text: data.reply });
      state.lastReply = data.reply;
      // Turn the "Thinking…" bubble into the reply in place, instead of
      // redrawing the whole conversation (redrawing made the page jump to the top).
      if (state.current.id === a.id && thinking.isConnected) {
        thinking.className = 'message assistant';
        thinking.textContent = data.reply;
        copyLast.hidden = false;
        reveal(thinking, 'start'); // show the start of the reply so it reads top-down
      } else if (state.current.id === a.id) {
        renderConversation();
      }
    } catch (err) {
      thinking.className = 'message error';
      thinking.textContent = errors[err.message] || 'Something went wrong. Please try again.';
      reveal(thinking, 'end');
      convo.turns.pop();
    } finally {
      send.disabled = false;
    }
  });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      form.requestSubmit();
    }
  });

  copyLast.addEventListener('click', async () => {
    const convo = state.conversations[state.current.id];
    const last = [...convo.turns].reverse().find((t) => t.role === 'assistant');
    if (!last) return;
    await navigator.clipboard.writeText(last.text);
    copyLast.textContent = 'Copied';
    setTimeout(() => { copyLast.textContent = 'Copy last reply'; }, 1500);
  });

  el('new-chat').addEventListener('click', () => {
    state.conversations[state.current.id] = { id: null, turns: [] };
    renderConversation();
  });

  el('sign-out').addEventListener('click', async () => {
    await fetch('/auth/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    window.location.href = '/login';
  });

  api('/api/me').then((me) => {
    el('school-name').textContent = `${me.schoolName} Staff Assistants`;
    el('greeting').textContent = me.name ? `Hi, ${me.name}` : '';
    state.assistants = me.assistants;
    for (const a of me.assistants) {
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.id = a.id;
      b.textContent = a.name;
      b.addEventListener('click', () => selectAssistant(a));
      li.appendChild(b);
      list.appendChild(li);
    }
  }).catch(() => {});
})();
