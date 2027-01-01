/* 14-shortcut.js — تشغيل المؤقت الحر من الرابط: ?timer=free أو ?timer=free&minutes=30 */
(function(){
  const params = new URLSearchParams(location.search);
  if(params.get('timer') !== 'free') return;
  const minutes = parseInt(params.get('minutes'), 10);
  let tries = 0, opened = false;

  const wait = setInterval(() => {
    if(++tries > 480){ clearInterval(wait); return; } // دقيقتان

    // ننتظر حتى يظهر التطبيق (بعد تسجيل الدخول)، ثم نفتح قسم التركيز
    if(!opened){
      const btn = Array.from(document.querySelectorAll('#app button, #app a, #app [onclick]'))
        .find(el => el.textContent.includes('التركيز') && el.textContent.trim().length < 40 && !el.closest('#focusView'));
      if(!btn) return;
      btn.click();
      opened = true;
      return;
    }
    if(!document.getElementById('focusView')) return;
    clearInterval(wait);
    history.replaceState(null, '', location.pathname + location.hash);

    // لا نلمس جلسة شغالة أو موقوفة مؤقتًا
    if(timerRunning || stopwatchRunning || timerRemainingMs > 0 || stopwatchElapsedMs > 0){
      renderFocusView();
      return;
    }
    timerMode = 'free';
    renderFocusView();
    if(minutes > 0){
      const input = document.getElementById('freeMinutes');
      if(input){ input.value = minutes; }
    }
    startTimer();
    // الآيفون لا يسمح بالصوت قبل لمسة
    document.addEventListener('pointerdown', () => {
      try{ getAudioCtx().resume(); }catch(e){}
    }, {once:true});
  }, 250);
})();