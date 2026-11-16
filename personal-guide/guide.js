(() => {
  const modules = Array.from(document.querySelectorAll(".module"));
  const chips = Array.from(document.querySelectorAll(".chip[data-layer]"));
  const search = document.querySelector("#module-search");
  const count = document.querySelector("#module-count");
  const empty = document.querySelector("#search-empty");
  const expand = document.querySelector("#expand-modules");
  const sections = Array.from(document.querySelectorAll("section[id]"));
  const navLinks = Array.from(document.querySelectorAll(".rail-nav a"));
  const progressBar = document.querySelector("#progress-bar");
  const progressValue = document.querySelector("#progress-value");
  const backTop = document.querySelector("#back-top");

  let activeLayer = "all";

  const normalise = (value) => (value || "").toLowerCase().trim();

  function moduleMatches(module, query) {
    const layers = (module.dataset.layer || "").split(" ");
    if (activeLayer !== "all" && !layers.includes(activeLayer)) {
      return false;
    }
    if (!query) {
      return true;
    }
    const haystack = normalise(`${module.dataset.search || ""} ${module.textContent}`);
    return haystack.includes(query);
  }

  function updateModules() {
    if (!modules.length) {
      return;
    }
    const query = normalise(search ? search.value : "");
    let visible = 0;

    modules.forEach((module) => {
      const show = moduleMatches(module, query);
      module.hidden = !show;
      if (show) {
        visible += 1;
      } else {
        module.open = false;
      }
    });

    if (count) {
      count.textContent = `${visible} of ${modules.length} modules`;
    }
    if (empty) {
      empty.hidden = visible !== 0;
    }
    syncExpandLabel();
  }

  function visibleModules() {
    return modules.filter((module) => !module.hidden);
  }

  function syncExpandLabel() {
    if (!expand) {
      return;
    }
    const open = visibleModules();
    const allOpen = open.length > 0 && open.every((module) => module.open);
    expand.textContent = allOpen ? "Collapse all" : "Expand all";
    expand.setAttribute("aria-expanded", String(allOpen));
  }

  chips.forEach((chip) => {
    chip.addEventListener("click", () => {
      activeLayer = chip.dataset.layer || "all";
      chips.forEach((item) => {
        const active = item === chip;
        item.classList.toggle("is-active", active);
        item.setAttribute("aria-pressed", String(active));
      });
      updateModules();
    });
  });

  if (search) {
    search.addEventListener("input", updateModules);
    search.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        search.value = "";
        updateModules();
        search.blur();
      }
    });
  }

  if (expand) {
    expand.addEventListener("click", () => {
      const open = visibleModules();
      const shouldOpen = !(open.length > 0 && open.every((module) => module.open));
      open.forEach((module) => {
        module.open = shouldOpen;
      });
      syncExpandLabel();
    });
  }

  modules.forEach((module) => {
    module.addEventListener("toggle", syncExpandLabel);
  });

  function setActiveNav() {
    if (!sections.length) {
      return;
    }
    const marker = window.scrollY + Math.min(220, window.innerHeight * 0.28);
    let current = sections[0];
    sections.forEach((section) => {
      if (section.offsetTop <= marker) {
        current = section;
      }
    });
    navLinks.forEach((link) => {
      const active = link.getAttribute("href") === `#${current.id}`;
      link.classList.toggle("is-active", active);
      if (active) {
        link.setAttribute("aria-current", "location");
      } else {
        link.removeAttribute("aria-current");
      }
    });
  }

  function setProgress() {
    const scrollable = document.documentElement.scrollHeight - window.innerHeight;
    const ratio = scrollable > 0 ? window.scrollY / scrollable : 0;
    const percent = Math.max(0, Math.min(100, Math.round(ratio * 100)));
    if (progressBar) {
      progressBar.style.transform = `scaleX(${percent / 100})`;
    }
    if (progressValue) {
      progressValue.textContent = `${percent}%`;
    }
    if (backTop) {
      backTop.classList.toggle("is-visible", window.scrollY > 640);
    }
  }

  let ticking = false;
  function onScroll() {
    if (ticking) {
      return;
    }
    ticking = true;
    window.requestAnimationFrame(() => {
      setActiveNav();
      setProgress();
      ticking = false;
    });
  }

  window.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("resize", onScroll);

  if (backTop) {
    backTop.addEventListener("click", () => {
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
  }

  updateModules();
  setActiveNav();
  setProgress();
})();

(() => {
  const bank = document.querySelector("#viva-bank");
  if (!bank) {
    return;
  }

  const questions = Array.from(bank.querySelectorAll(".viva-q"));
  const groups = Array.from(bank.querySelectorAll(".viva-group"));
  const chips = Array.from(document.querySelectorAll("[data-viva-topic]"));
  const search = document.querySelector("#viva-search");
  const count = document.querySelector("#viva-count");
  const empty = document.querySelector("#viva-empty");
  const expand = document.querySelector("#expand-viva");

  let activeTopic = "all";

  const normalise = (value) => (value || "").toLowerCase().trim();

  function matches(question, query) {
    const topics = (question.dataset.topics || "").split(" ");
    if (activeTopic !== "all" && !topics.includes(activeTopic)) {
      return false;
    }
    if (!query) {
      return true;
    }
    const haystack = normalise(`${question.dataset.search || ""} ${question.textContent}`);
    return haystack.includes(query);
  }

  function visibleQuestions() {
    return questions.filter((question) => !question.hidden);
  }

  function syncExpandLabel() {
    if (!expand) {
      return;
    }
    const visible = visibleQuestions();
    const allOpen = visible.length > 0 && visible.every((question) => question.open);
    expand.textContent = allOpen ? "Collapse all" : "Expand all";
    expand.setAttribute("aria-expanded", String(allOpen));
  }

  function updateQuestions() {
    const query = normalise(search ? search.value : "");
    let visible = 0;

    questions.forEach((question) => {
      const show = matches(question, query);
      question.hidden = !show;
      if (show) {
        visible += 1;
      } else {
        question.open = false;
      }
    });

    groups.forEach((group) => {
      group.hidden = !group.querySelector(".viva-q:not([hidden])");
    });

    if (count) {
      count.textContent = `${visible} question${visible === 1 ? "" : "s"}`;
    }
    if (empty) {
      empty.hidden = visible !== 0;
    }
    syncExpandLabel();
  }

  chips.forEach((chip) => {
    chip.addEventListener("click", () => {
      activeTopic = chip.dataset.vivaTopic || "all";
      chips.forEach((item) => {
        const active = item === chip;
        item.classList.toggle("is-active", active);
        item.setAttribute("aria-pressed", String(active));
      });
      updateQuestions();
    });
  });

  if (search) {
    search.addEventListener("input", updateQuestions);
    search.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        search.value = "";
        updateQuestions();
        search.blur();
      }
    });
  }

  if (expand) {
    expand.addEventListener("click", () => {
      const visible = visibleQuestions();
      const shouldOpen = !(visible.length > 0 && visible.every((question) => question.open));
      visible.forEach((question) => {
        question.open = shouldOpen;
      });
      syncExpandLabel();
    });
  }

  questions.forEach((question) => {
    question.addEventListener("toggle", syncExpandLabel);
  });

  updateQuestions();
})();
