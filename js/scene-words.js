// Words painted inside the WebGL scenes, and the two font families the scenes draw with.
// Change them here to rebrand the demo; the scenes read them once at start.
export const FONT = { display: 'Bricolage Display', body: 'Fraunces' };

export const WORDS = {
  // Stamped on the six spokes of the cutterhead in the first scene, clockwise from the top.
  cutters: ['React.js', 'Node.js', 'Express', 'MongoDB', 'FastAPI', 'Python'],
  // Cast in the hub at the centre of the cutterhead.
  headMark: 'VSK',
  // Spare cutters on the rack in the tunnel wall: one per tab in "Skills & Projects".
  rackSize: 7,
  // Stencilled along the tunnel wall, one block per row (1 to 3 lines each, upper case).
  stencils: [
    ['BITSURE BID', 'COMPLIANCE'],
    ['KEYSTROKE', 'STRESS + IOT', 'TEKNOFEST 2025'],
    ['MRI BRAIN', 'TUMOR CNN'],
    ['FULL STACK WEB'],
  ],
  // The builder's plate on the cab wall: three upper-case lines, then a small source line.
  plate: ['KONGU ENGINEERING COLLEGE', 'B.SC. INFORMATION SYSTEMS', 'CLASS OF 2027 · CGPA 7.61'],
  plateSource: 'PEARSON MEPRO · ENGLISH',
  // The word on the phone screen in the empty cab.
  phone: 'Vibish SK',
};
