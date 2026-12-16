/** Joint positions (metres, a 1.8 m player standing in his bind pose, facing +Z, his left +X) of the modelled
 *  outfield body in public/models. The skeleton takes its proportions from them, so the model's limbs fit the bones
 *  the simulation moves - and the simulation is the same whether or not the models have loaded (tests never do). */
export const MODEL_JOINTS: Record<string, readonly [number, number, number]> = {
  pelvis: [0.00000, 1.01106, -0.01888],
  spine1: [-0.00064, 1.13754, -0.02271],
  spine2: [-0.00128, 1.26401, -0.02654],
  chest: [-0.00194, 1.39432, -0.03049],
  neck: [-0.00303, 1.48629, -0.03328],
  head: [-0.00388, 1.55857, -0.03547],
  clavL: [0.03486, 1.43589, -0.03160],
  armL: [0.18640, 1.43589, -0.04815],
  foreL: [0.29901, 1.21454, -0.06752],
  handL: [0.44657, 1.02815, 0.02713],
  clavR: [-0.03970, 1.43977, -0.03201],
  armR: [-0.18640, 1.43977, -0.04754],
  foreR: [-0.30289, 1.21843, -0.06807],
  handR: [-0.45046, 1.02815, 0.02736],
  thighL: [0.09883, 0.91817, -0.01888],
  shinL: [0.14368, 0.54662, 0.00646],
  footL: [0.18836, 0.12570, -0.02094],
  toeL: [0.21758, 0.04116, 0.05437],
  thighR: [-0.10133, 0.91740, -0.01888],
  shinR: [-0.14756, 0.54274, 0.00646],
  footR: [-0.18600, 0.13727, -0.02798],
  toeR: [-0.21654, 0.04091, 0.05695],
};
