// Words painted inside the WebGL scenes, and the two font families the scenes draw with.
// Change them here to rebrand the demo; the scenes read them once at start.
export const FONT = { display: 'Bricolage Display', body: 'Fraunces' };

export const WORDS = {
  // Stamped on the six spokes of the cutterhead in the first scene, clockwise from the top.
  cutters: ['Kestrel', 'Marlin', 'Heron', 'Tern', 'Puffin', 'Wren'],
  // Cast in the hub at the centre of the cutterhead.
  headMark: 'RS',
  // Spare cutters on the rack in the tunnel wall: one per tab in "Switch models mid-thread".
  rackSize: 7,
  // Stencilled along the tunnel wall, one block per row (1 to 3 lines each, upper case).
  stencils: [
    ['NEVER KILL', 'BY NAME'],
    ['KEEP TESTS OFF', 'YOUR REAL', 'DATABASE'],
    ['NO ENDLESS', 'REPAINTING', 'ANIMATIONS'],
    ['EXPECT ROUGH EDGES'],
  ],
  // The builder's plate on the cab wall: three upper-case lines, then a small source line.
  plate: ['MOST OF RINGSET IS', 'NOW WRITTEN BY RINGSET,', 'OFTEN STEERED FROM A PHONE.'],
  plateSource: 'HOUSE-RULES.md',
  // The word on the phone screen in the empty cab.
  phone: 'ringset up',
};
