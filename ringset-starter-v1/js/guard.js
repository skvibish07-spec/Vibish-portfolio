// Runs in the head before the page paints: hides the page behind the loading picture until the
// WebGL stage is ready (the engine removes these classes), with an 8 second safety net.
(function (d) { d.classList.add('stage-guard'); setTimeout(function () { d.classList.remove('stage-guard', 'stage-loading'); }, 8000); })(document.documentElement);
