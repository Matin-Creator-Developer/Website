/* ==========================================================================
   MATIN MOHAMMADI PERSONAL WEBSITE - MASTER SCRIPT
   1. Matrix Gateway (index.html): Typing Effect, Language Switch, Black Hole
   2. Hamburger Menu Drawer (All Pages)
   3. Scroll Reveal Animations
   ========================================================================== */

document.addEventListener('DOMContentLoaded', () => {
    initGateway();
    initDrawer();
    initReveal();
});

/* ---------------- 1. MATRIX GATEWAY (index.html) ---------------- */
function initGateway() {
    if (document.body.id !== 'gateway') return;

    const langBtn = document.getElementById('lang-btn');
    const warn1 = document.getElementById('warn1');
    const warn2 = document.getElementById('warn2');
    const warn3 = document.getElementById('warn3');
    const redPill = document.getElementById('red-pill');
    const bluePill = document.getElementById('blue-pill');
    const blackHole = document.getElementById('black-hole');

    const copy = {
        fa: {
            dir: 'rtl',
            btn: 'EN 🇺🇸',
            w1: '> اتصال به دروازه مرکزی برقرار شد...',
            w2: '> هشدار: با عبور از این دروازه وارد دنیای واقعی کدنویسی و پروژه‌های متین می‌شوید.',
            w3: '> انتخاب با توست: کپسول قرمز برای ورود، کپسول آبی برای بازگشت.',
            redText: 'Enter',
            blueText: 'Exit',
            redHref: 'fa.home.html'
        },
        en: {
            dir: 'ltr',
            btn: 'FA 🇮🇷',
            w1: '> Connection to Central Gateway established...',
            w2: '> Warning: Beyond this gate lies Matin’s world of code, apps, and digital engineering.',
            w3: '> Your choice: Red pill to enter, Blue pill to leave.',
            redText: 'Enter',
            blueText: 'Exit',
            redHref: 'en.home.html'
        }
    };

    let currentLang = 'fa';
    let typingToken = 0;

    function typeLines(lines, token) {
        const els = [warn1, warn2, warn3];
        els.forEach(el => {
            if (el) {
                el.textContent = '';
                el.classList.remove('cursor-active');
            }
        });

        let lineIdx = 0;
        let charIdx = 0;

        function startLine() {
            if (token !== typingToken || lineIdx >= lines.length) return;
            els.forEach(el => { if (el) el.classList.remove('cursor-active'); });
            const el = els[lineIdx];
            if (el) el.classList.add('cursor-active');
            // ۳ بار چشمک زدن کرسر (3 * 340ms ≈ 1020ms) قبل از شروع تایپ هر خط
            setTimeout(typeChar, 1950);
        }

        function typeChar() {
            if (token !== typingToken || lineIdx >= lines.length) return;
            const el = els[lineIdx];
            const text = lines[lineIdx];
            if (el && charIdx < text.length) {
                el.textContent += text.charAt(charIdx);
                charIdx++;
                setTimeout(typeChar, 22 + Math.floor(Math.random() * 18));
            } else {
                lineIdx++;
                charIdx = 0;
                if (lineIdx < lines.length) {
                    setTimeout(startLine, 180);
                }
            }
        }

        startLine();
    }

    function applyGatewayLang(lang) {
        currentLang = lang;
        const c = copy[lang];
        document.documentElement.lang = lang;
        document.documentElement.dir = c.dir;
        if (langBtn) langBtn.textContent = c.btn;
        if (redPill) {
            redPill.textContent = c.redText;
            redPill.setAttribute('href', c.redHref);
        }
        if (bluePill) bluePill.textContent = c.blueText;

        typingToken++;
        typeLines([c.w1, c.w2, c.w3], typingToken);
    }

    if (langBtn) {
        langBtn.addEventListener('click', () => {
            applyGatewayLang(currentLang === 'fa' ? 'en' : 'fa');
        });
    }

    let isExiting = false;
    function runCommand(cmdText, onDone) {
        if (isExiting) return;
        isExiting = true;
        typingToken++;
        [warn1, warn2, warn3].forEach(el => { if (el) el.classList.remove('cursor-active'); });
        const termBody = document.querySelector('.terminal-body');
        if (!termBody) { onDone(); return; }
        let cmdLine = document.getElementById('cmd-line');
        if (!cmdLine) {
            cmdLine = document.createElement('p');
            cmdLine.id = 'cmd-line';
            cmdLine.className = 'cmd-line cursor-solid';
            termBody.appendChild(cmdLine);
        }
        cmdLine.textContent = '';
        let i = 0;
        function stepCmd() {
            if (i < cmdText.length) {
                cmdLine.textContent += cmdText.charAt(i);
                i++;
                setTimeout(stepCmd, 65);
            } else {
                setTimeout(onDone, 280);
            }
        }
        stepCmd();
    }

    if (redPill) {
        redPill.addEventListener('click', (e) => {
            e.preventDefault();
            const target = redPill.getAttribute('href');
            runCommand('> Enter', () => {
                if (blackHole) blackHole.classList.add('active');
                setTimeout(() => { window.location.href = target; }, 780);
            });
        });
    }

    if (bluePill) {
        bluePill.addEventListener('click', (e) => {
            e.preventDefault();
            const target = bluePill.getAttribute('href') || 'https://google.com';
            runCommand('> Exit', () => {
                window.location.href = target;
            });
        });
    }

    applyGatewayLang('fa');
}

/* ---------------- 2. HAMBURGER DRAWER (ALL PAGES) ---------------- */
function initDrawer() {
    const openBtn = document.getElementById('menu-open-btn');
    const closeBtn = document.getElementById('menu-close-btn');
    const drawer = document.getElementById('nav-drawer');
    const overlay = document.getElementById('drawer-overlay');

    if (!openBtn || !drawer || !overlay) return;

    const openMenu = () => {
        drawer.classList.add('open');
        overlay.classList.add('open');
        document.body.style.overflow = 'hidden';
    };

    const closeMenu = () => {
        drawer.classList.remove('open');
        overlay.classList.remove('open');
        document.body.style.overflow = '';
    };

    openBtn.addEventListener('click', openMenu);
    if (closeBtn) closeBtn.addEventListener('click', closeMenu);
    overlay.addEventListener('click', closeMenu);
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') closeMenu();
    });
}

/* ---------------- 3. SCROLL REVEAL ---------------- */
function initReveal() {
    const items = document.querySelectorAll('.reveal');
    if (!items.length) return;

    if (!('IntersectionObserver' in window)) {
        items.forEach(el => el.classList.add('visible'));
        return;
    }

    const observer = new IntersectionObserver((entries) => {
        entries.forEach(entry => {
            if (entry.isIntersecting) {
                entry.target.classList.add('visible');
                observer.unobserve(entry.target);
            }
        });
    }, { threshold: 0.1 });

    items.forEach(el => observer.observe(el));
}

// === Global: image error -> hide ===
document.addEventListener('error', e => {
    if (e.target && e.target.tagName === 'IMG') {
        e.target.style.display = 'none';
    }
}, true);

// === Global: coming soon buttons ===
document.addEventListener('click', e => {
    if (e.target.closest('.btn-soon')) e.preventDefault();
});

// === 404: sound toggle ===
document.addEventListener('DOMContentLoaded', () => {
    const v = document.getElementById('glitch-video');
    const btn = document.getElementById('sound-btn');
    if (!v || !btn) return;

    // شروع: بی‌صدا. ایموجی: 🔇 (یعنی «بزن تا صدا بیاد»)
    v.muted = true;
    btn.textContent = '🔇';
    btn.setAttribute('aria-label', 'Play sound');

    btn.addEventListener('click', () => {
        if (v.muted) {
            v.muted = false;
            v.volume = 1;
            btn.textContent = '🔊';   // صدا پخش → «بزن تا قطع بشه»
            btn.setAttribute('aria-label', 'Mute sound');
            v.play().catch(() => {});
        } else {
            v.muted = true;
            btn.textContent = '🔇';   // صدا قطع → «بزن تا پخش شه»
            btn.setAttribute('aria-label', 'Play sound');
        }
    });
});

/* === Mockup Sliders v4 === */
document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('.mockup-slider').forEach(slider => {
        const track = slider.querySelector('.mockup-track');
        const slides = slider.querySelectorAll('.mockup-slide');
        const dots = slider.querySelectorAll('.mockup-dots .dot');
        const prev = slider.querySelector('.mockup-nav.prev');
        const next = slider.querySelector('.mockup-nav.next');
        if (!track || !slides.length) return;

        let idx = 0;
        const total = slides.length;

        function updateButtons() {
            // دکمه‌ی چپ = بعدی (next)
            // دکمه‌ی راست = قبلی (prev)
            if (prev) prev.disabled = (idx === total - 1);  // چپ = بعدی
            if (next) next.disabled = (idx === 0);           // راست = قبلی
        }

        function go(i) {
            idx = Math.max(0, Math.min(total - 1, i));
            const isRTL = getComputedStyle(slider).direction === 'rtl';
            track.style.transform = `translateX(${isRTL ? '' : '-'}${idx * 100}%)`;
            dots.forEach((d, j) => d.classList.toggle('active', j === idx));
            updateButtons();
        }

        // دکمه‌ی چپ = برو بعدی (idx + 1)
        prev?.addEventListener('click', () => go(idx + 1));
        // دکمه‌ی راست = برو قبلی (idx - 1)
        next?.addEventListener('click', () => go(idx - 1));
        dots.forEach((d, j) => d.addEventListener('click', () => go(j)));

        // سوایپ لمسی (با touchstart/touchmove/touchend)
        let touchStartX = 0;
        let touchStartY = 0;
        let touchMoved = false;

        track.addEventListener('touchstart', e => {
            touchStartX = e.touches[0].clientX;
            touchStartY = e.touches[0].clientY;
            touchMoved = false;
        }, { passive: true });

        track.addEventListener('touchmove', e => {
            if (touchStartX === 0) return;
            const dx = e.touches[0].clientX - touchStartX;
            const dy = e.touches[0].clientY - touchStartY;
            // اگه حرکت افقی بود، اسکرول عمودی رو بلاک کن
            if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 10) {
                touchMoved = true;
                e.preventDefault();
            }
        }, { passive: false });

        track.addEventListener('touchend', e => {
            if (!touchMoved) {
                touchStartX = 0;
                return;
            }
            const dx = e.changedTouches[0].clientX - touchStartX;
            if (Math.abs(dx) > 50) {
                // سوایپ به چپ (dx < 0) → برو بعدی
                // سوایپ به راست (dx > 0) → برو قبلی
                go(dx > 0 ? idx + 1 : idx - 1);
            }
            touchStartX = 0;
            touchMoved = false;
        });

        go(0);
    });
});
