(function () {
  const root = document.getElementById('login');
  const message = document.getElementById('message');
  const clientId = root.dataset.clientId;

  const reasons = {
    inactive: 'Your access is not active. Please contact the school office if you think this is a mistake.',
    expired: 'Your sign-in has expired. Please sign in again.',
  };
  if (reasons[root.dataset.reason]) message.textContent = reasons[root.dataset.reason];

  async function onCredential(response) {
    message.textContent = 'Checking your access…';
    try {
      const res = await fetch('/auth/google', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ credential: response.credential }),
      });
      if (res.ok) {
        window.location.href = '/';
        return;
      }
      const body = await res.json().catch(() => ({}));
      if (body.error === 'not_active') {
        message.textContent = reasons.inactive;
      } else if (body.error === 'access_check_unavailable') {
        message.textContent = 'The access check is temporarily unavailable. Please try again in a minute.';
      } else {
        message.textContent = 'Sign-in did not work. Please try again.';
      }
    } catch {
      message.textContent = 'Could not reach the server. Please check your connection and try again.';
    }
  }

  function start() {
    if (!window.google || !google.accounts || !google.accounts.id) {
      setTimeout(start, 100);
      return;
    }
    google.accounts.id.initialize({ client_id: clientId, callback: onCredential, ux_mode: 'popup' });
    google.accounts.id.renderButton(document.getElementById('google-button'), {
      theme: 'outline',
      size: 'large',
      text: 'signin_with',
      shape: 'pill',
    });
  }
  start();
})();
