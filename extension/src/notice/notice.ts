const params = new URLSearchParams(window.location.search);
const reason = params.get('reason');

const messageEl = document.getElementById('notice-message');
if (messageEl && reason) {
  messageEl.textContent = reason;
}

const closeBtn = document.getElementById('close-btn');
closeBtn?.addEventListener('click', () => {
  window.close();
});

window.addEventListener('keydown', (event: KeyboardEvent) => {
  if (event.key === 'Escape' || event.key === 'Enter') {
    window.close();
  }
});
