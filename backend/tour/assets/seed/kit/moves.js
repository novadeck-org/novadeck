// How actors move, with nothing drawn: acceleration towards where the stick points, friction when
// it's let go, a dash, knockback and stuns. kit/actors.js draws them.
// Movement after swarm-test4's physics (accel/friction, sub-stepped dash); knockback after
// NIGHTHAUL's sim.js.

// What every actor moves like unless the rules say otherwise (`rules.moves`, `rules.player`).
export const MOVES = {
  speed: 9, // units a second at full stick
  accel: 12, // how fast it gets up to speed (higher = snappier)
  friction: 7, // how fast it stops once let go (lower = icier)
  dashSpeed: 28,
  dashTime: 0.16, // seconds
  dashCooldown: 1.2,
  radius: 0.55,
  maxHp: 100,
}

// Turns an actor's input into movement for one fixed step. Returns what happened ("dash").
export const stepActor = (a, input, dt, world) => {
  const events = []
  const dec = (k) => { a[k] = a[k] > dt ? a[k] - dt : 0 }
  dec("dashT"); dec("dashCd"); dec("stunT")
  let mx = input?.mx || 0, mz = input?.mz || 0
  const len = Math.hypot(mx, mz)
  if (len > 1) { mx /= len; mz /= len }
  if (a.stunT > 0 || !a.alive || a.frozen) { mx = 0; mz = 0 }

  if (input?.dash && a.dashCd === 0 && a.stunT === 0 && a.alive && !a.frozen && a.dashSpeed > 0) {
    const moving = Math.hypot(mx, mz) > 0.1
    a.dashX = moving ? mx / Math.hypot(mx, mz) : Math.cos(a.facing)
    a.dashZ = moving ? mz / Math.hypot(mx, mz) : Math.sin(a.facing)
    a.dashT = a.dashTime
    a.dashCd = a.dashCooldown
    events.push("dash")
  }
  const speed = a.speed * (a.slow ?? 1)
  if (a.dashT > 0) {
    a.vx = a.dashX * a.dashSpeed
    a.vz = a.dashZ * a.dashSpeed
    if (a.dashT <= dt) { a.vx = a.dashX * speed; a.vz = a.dashZ * speed }
  } else {
    const moving = mx || mz
    const k = 1 - Math.exp(-(moving ? a.accel : a.friction) * dt)
    a.vx += (mx * speed - a.vx) * k
    a.vz += (mz * speed - a.vz) * k
  }
  const damp = Math.exp(-7 * dt)
  a.kx = Math.abs(a.kx) < 0.2 ? 0 : a.kx * damp
  a.kz = Math.abs(a.kz) < 0.2 ? 0 : a.kz * damp
  const before = { x: a.x, z: a.z }
  if (world.moveCircle(a, (a.vx + a.kx) * dt, (a.vz + a.kz) * dt, a.radius) && a.dashT > 0) events.push("wall")
  // What it actually moved, so a wall soaks up speed instead of storing it.
  if (dt > 0) { a.vx = a.dashT > 0 ? a.vx : (a.x - before.x) / dt - a.kx; a.vz = a.dashT > 0 ? a.vz : (a.z - before.z) / dt - a.kz }
  const moved = Math.hypot(a.vx, a.vz)
  if (moved > 0.6) a.facing = Math.atan2(a.vz, a.vx)
  return events
}
