(function initPublishStepNavigation() {
  var currentStep = 1;
  var originalOpenMultiPublishDraft = window.openMultiPublishDraft;

  function isDesktop() {
    return Boolean(window.matchMedia && window.matchMedia('(min-width: 1024px)').matches);
  }

  function updateFooter(step) {
    var backButton = document.getElementById('btnPublishStepBack');
    var nextButton = document.getElementById('btnPublishStepNext');
    var saveButton = document.getElementById('btnSavePublishDraft');

    if (isDesktop()) {
      if (backButton) backButton.hidden = true;
      if (nextButton) nextButton.hidden = true;
      if (saveButton) saveButton.hidden = false;
      return;
    }

    if (backButton) backButton.hidden = step === 1;
    if (nextButton) nextButton.hidden = step === 3;
    if (saveButton) saveButton.hidden = step !== 3;
  }

  window.setPublishMobileStep = function setPublishMobileStep(step, options) {
    var parsedStep = Math.max(1, Math.min(3, Number(step) || 1));
    var stepValue = String(parsedStep);
    var shouldScroll = !options || options.scroll !== false;
    currentStep = parsedStep;

    document.querySelectorAll('.publish-step-btn').forEach(function updateStepButton(button) {
      var active = button.dataset.publishStep === stepValue;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', active ? 'true' : 'false');
      button.setAttribute('tabindex', active ? '0' : '-1');
    });

    var panel = document.querySelector('.publish-section[data-publish-step-panel="' + stepValue + '"]');
    document.querySelectorAll('.publish-section[data-publish-step-panel]').forEach(function updatePanel(section) {
      var active = section === panel;
      section.classList.toggle('is-active', active);
      section.setAttribute('aria-hidden', !isDesktop() && !active ? 'true' : 'false');
    });

    updateFooter(parsedStep);

    if (!panel) return;
    if (isDesktop() && shouldScroll) {
      panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      return;
    }

    var modalBody = document.querySelector('#multiPublishModal .modal-body');
    if (modalBody) modalBody.scrollTo({ top: 0, behavior: shouldScroll ? 'smooth' : 'auto' });
  };

  window.openMultiPublishDraft = function openMultiPublishDraftWithStepReset() {
    var result = originalOpenMultiPublishDraft
      ? originalOpenMultiPublishDraft.apply(this, arguments)
      : undefined;
    window.setPublishMobileStep(1, { scroll: false });
    return result;
  };

  document.addEventListener('click', function handlePublishStepClick(event) {
    var stepButton = event.target.closest ? event.target.closest('.publish-step-btn') : null;
    if (stepButton && stepButton.dataset.publishStep) {
      window.setPublishMobileStep(stepButton.dataset.publishStep);
      return;
    }

    if (event.target.closest && event.target.closest('#btnPublishStepBack')) {
      window.setPublishMobileStep(currentStep - 1);
      return;
    }

    if (event.target.closest && event.target.closest('#btnPublishStepNext')) {
      window.setPublishMobileStep(currentStep + 1);
      return;
    }

    if (event.target.closest && event.target.closest('.publish-jump-button')) {
      window.setPublishMobileStep(3);
    }
  });

  window.addEventListener('resize', function syncPublishStepLayout() {
    updateFooter(currentStep);
    document.querySelectorAll('.publish-section[data-publish-step-panel]').forEach(function updatePanel(section) {
      var active = section.dataset.publishStepPanel === String(currentStep);
      section.setAttribute('aria-hidden', !isDesktop() && !active ? 'true' : 'false');
    });
  });
})();
