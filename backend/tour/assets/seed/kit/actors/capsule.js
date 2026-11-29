// The plain starter's runner: a capsule with a visor that shows which way it faces.
// An actor is { name, create({ THREE, tint, name, player, scale }) } → { object, update(dt, s) }.
// The kit places `object` at the feet (y = 0) and turns it; the model faces +z. Each frame it gets
// s = { time, speed (0..1.5 of top speed), dashing, hurt (0..1), stunned, alive, safe, camo
// (0..1), shield, firing, aim (radians, relative to the body), carrying }.

export default {
  name: "Capsule",
  create({ THREE, tint = 0xffffff, player = false, scale = 1 }) {
    const object = new THREE.Group()
    const color = new THREE.Color(tint)
    const skin = new THREE.MeshLambertMaterial({ color: color.clone().lerp(new THREE.Color(0xffffff), 0.35), emissive: color.clone().multiplyScalar(0.12), transparent: true })
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.45, 0.7, 4, 12), skin)
    body.position.y = 0.8
    const visor = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.16, 0.2), new THREE.MeshBasicMaterial({ color: 0x23262c, transparent: true }))
    visor.position.set(0, 1.1, 0.36)
    const tilt = new THREE.Group()
    tilt.add(body, visor)
    object.add(tilt)
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.62, 0.72, 32).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: player ? 0xffffff : color, transparent: true, opacity: 0.8 }))
    ring.position.y = 0.02
    object.add(ring)
    const bubble = new THREE.Mesh(new THREE.SphereGeometry(1.15, 20, 14), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.18, depthWrite: false }))
    bubble.position.y = 0.85
    bubble.visible = false
    object.add(bubble)
    object.scale.setScalar(scale)
    const base = skin.emissive.clone()
    return {
      object,
      update(dt, s) {
        tilt.rotation.x = Math.min(1.5, s.speed) * 0.18
        body.position.y = 0.8 + Math.abs(Math.sin(s.time * 11)) * 0.06 * Math.min(1, s.speed)
        if (s.hurt > 0) skin.emissive.setScalar(s.hurt)
        else if (s.stunned) skin.emissive.copy(base).multiplyScalar(2 + 2 * Math.sin(s.time * 30))
        else skin.emissive.copy(base)
        const fade = 1 - (s.camo ?? 0) * 0.85
        skin.opacity = visor.material.opacity = fade
        ring.material.opacity = (s.safe ? 0.3 + 0.7 * Math.abs(Math.sin(s.time * 14)) : 0.8) * fade
        bubble.visible = !!s.shield
      },
    }
  },
}
