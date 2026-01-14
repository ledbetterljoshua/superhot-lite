import { useRef, useState, useEffect, useCallback } from 'react'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { PointerLockControls, Edges } from '@react-three/drei'
import * as THREE from 'three'
import './index.css'

// Game constants
const PLAYER_SPEED = 5
const ENEMY_SPEED = 2
const ARENA_SIZE = 30
const BULLET_SPEED = 30 // Fast player bullets
const BULLET_MAX_DISTANCE = 50
const ENEMY_BULLET_SPEED = 12 // Slower enemy bullets for dodging
const ENEMY_SHOOT_INTERVAL = 3 // Shoot every 3 seconds of game-time
const BULLET_LIFETIME = 5 // Max seconds a bullet exists

// Types
interface Enemy {
  id: number
  position: THREE.Vector3
  dead: boolean
  deathTime?: number
  deathPosition?: THREE.Vector3
  lastShootTime: number // Track when enemy last shot (in game-time)
  gameTimeAlive: number // Track total game-time enemy has been alive
}

interface Bullet {
  id: number
  position: THREE.Vector3
  direction: THREE.Vector3
  spawnPosition: THREE.Vector3
  lifetime: number // How long the bullet has existed (in game-time)
  fromEnemy: boolean // Whether bullet is from enemy (not player)
}

interface Particle {
  id: number
  position: THREE.Vector3
  velocity: THREE.Vector3
  rotation: THREE.Euler
  rotationVelocity: THREE.Euler
  life: number
  maxLife: number
}

interface GameState {
  enemies: Enemy[]
  kills: number
  wave: number
  gameOver: boolean
  started: boolean
  particles: Particle[]
  bullets: Bullet[]
  muzzleFlash: boolean
  screenShake: number
  currentLevel: number
}

// Level system types
type ObstacleType = 'pillar' | 'wall' | 'cover' | 'platform' | 'crate'

interface Obstacle {
  type: ObstacleType
  position: [number, number, number]
  size?: [number, number, number] // width, height, depth
  rotation?: number // Y-axis rotation in radians
}

interface SpawnPoint {
  position: [number, number, number]
  angle?: number // Direction enemy faces (radians)
}

interface Level {
  name: string
  playerSpawn: [number, number, number]
  enemySpawns: SpawnPoint[]
  obstacles: Obstacle[]
  arenaSize?: number
}

// Level definitions
const LEVELS: Level[] = [
  {
    name: "The Lobby",
    playerSpawn: [0, 1.6, 0],
    arenaSize: 30,
    enemySpawns: [
      { position: [15, 0, 0] },
      { position: [-15, 0, 0] },
      { position: [0, 0, 15] },
      { position: [0, 0, -15] },
      { position: [10, 0, 10] },
      { position: [-10, 0, 10] },
      { position: [10, 0, -10] },
      { position: [-10, 0, -10] },
    ],
    obstacles: [
      // Central pillars
      { type: 'pillar', position: [5, 0, 5] },
      { type: 'pillar', position: [-5, 0, 5] },
      { type: 'pillar', position: [5, 0, -5] },
      { type: 'pillar', position: [-5, 0, -5] },

      // Cover walls
      { type: 'cover', position: [8, 0, 0], rotation: Math.PI / 2 },
      { type: 'cover', position: [-8, 0, 0], rotation: Math.PI / 2 },
      { type: 'cover', position: [0, 0, 8] },
      { type: 'cover', position: [0, 0, -8] },

      // Corner pillars
      { type: 'pillar', position: [12, 0, 12] },
      { type: 'pillar', position: [-12, 0, 12] },
      { type: 'pillar', position: [12, 0, -12] },
      { type: 'pillar', position: [-12, 0, -12] },

      // Some crates for variety
      { type: 'crate', position: [3, 0, 10] },
      { type: 'crate', position: [-3, 0, -10] },
      { type: 'crate', position: [10, 0, 3] },
      { type: 'crate', position: [-10, 0, -3] },
    ]
  },
  {
    name: "The Corridor",
    playerSpawn: [0, 1.6, -12],
    arenaSize: 35,
    enemySpawns: [
      { position: [0, 0, 12] },
      { position: [5, 0, 8] },
      { position: [-5, 0, 8] },
      { position: [3, 0, 0] },
      { position: [-3, 0, 0] },
    ],
    obstacles: [
      // Long corridor walls
      { type: 'wall', position: [8, 0, 0], size: [1, 4, 30] },
      { type: 'wall', position: [-8, 0, 0], size: [1, 4, 30] },

      // Cover spots along corridor
      { type: 'cover', position: [4, 0, -6] },
      { type: 'cover', position: [-4, 0, -2] },
      { type: 'cover', position: [4, 0, 4] },
      { type: 'cover', position: [-4, 0, 8] },

      // Pillars at ends
      { type: 'pillar', position: [5, 0, -14] },
      { type: 'pillar', position: [-5, 0, -14] },
      { type: 'pillar', position: [5, 0, 14] },
      { type: 'pillar', position: [-5, 0, 14] },
    ]
  }
]

// Game state store (shared between components)
const gameStore = {
  timeScale: 0,
  playerPosition: new THREE.Vector3(0, 1.6, 0),
  playerVelocity: new THREE.Vector3(0, 0, 0), // Track player movement for enemy aim prediction
  isMoving: false,
  keys: { w: false, a: false, s: false, d: false },
  currentLevelObstacles: [] as Obstacle[],
}

// Collision detection helpers
function getObstacleCollisionBox(obstacle: Obstacle): { minX: number; maxX: number; minZ: number; maxZ: number; minY: number; maxY: number } {
  const [x, y, z] = obstacle.position

  switch (obstacle.type) {
    case 'pillar':
      // Cylinder approximated as square, radius 0.8
      return { minX: x - 0.9, maxX: x + 0.9, minZ: z - 0.9, maxZ: z + 0.9, minY: 0, maxY: 4 }
    case 'wall': {
      const size = obstacle.size || [1, 4, 6]
      const halfW = size[0] / 2
      const halfD = size[2] / 2
      // Handle rotation for walls
      if (obstacle.rotation && Math.abs(obstacle.rotation) > 0.1) {
        // Rotated - swap dimensions
        return { minX: x - halfD, maxX: x + halfD, minZ: z - halfW, maxZ: z + halfW, minY: 0, maxY: size[1] }
      }
      return { minX: x - halfW, maxX: x + halfW, minZ: z - halfD, maxZ: z + halfD, minY: 0, maxY: size[1] }
    }
    case 'cover': {
      // 3 x 1.2 x 0.4 box
      const halfW = 1.5
      const halfD = 0.2
      if (obstacle.rotation && Math.abs(obstacle.rotation) > 0.1) {
        return { minX: x - halfD, maxX: x + halfD, minZ: z - halfW, maxZ: z + halfW, minY: 0, maxY: 1.2 }
      }
      return { minX: x - halfW, maxX: x + halfW, minZ: z - halfD, maxZ: z + halfD, minY: 0, maxY: 1.2 }
    }
    case 'crate':
      // 1x1x1 box
      return { minX: x - 0.5, maxX: x + 0.5, minZ: z - 0.5, maxZ: z + 0.5, minY: 0, maxY: 1 }
    case 'platform': {
      const size = obstacle.size || [4, 0.5, 4]
      return { minX: x - size[0]/2, maxX: x + size[0]/2, minZ: z - size[2]/2, maxZ: z + size[2]/2, minY: y, maxY: y + size[1] }
    }
    default:
      return { minX: x - 0.5, maxX: x + 0.5, minZ: z - 0.5, maxZ: z + 0.5, minY: 0, maxY: 2 }
  }
}

function checkPointCollision(px: number, py: number, pz: number, obstacles: Obstacle[], radius: number = 0.3): boolean {
  for (const obstacle of obstacles) {
    const box = getObstacleCollisionBox(obstacle)
    // Check if point (with radius) intersects box
    if (px + radius > box.minX && px - radius < box.maxX &&
        pz + radius > box.minZ && pz - radius < box.maxZ &&
        py > box.minY && py < box.maxY) {
      return true
    }
  }
  return false
}

function checkBulletCollision(bullet: Bullet, obstacles: Obstacle[]): boolean {
  const { x, y, z } = bullet.position
  for (const obstacle of obstacles) {
    const box = getObstacleCollisionBox(obstacle)
    // Simple point-in-box check for bullets
    if (x > box.minX && x < box.maxX &&
        z > box.minZ && z < box.maxZ &&
        y > box.minY && y < box.maxY) {
      return true
    }
  }
  return false
}

// Screen shake effect
function ScreenShake({ intensity }: { intensity: number }) {
  const { camera } = useThree()

  useFrame(() => {
    if (intensity > 0) {
      // Apply random offset based on intensity
      const shakeX = (Math.random() - 0.5) * intensity * 0.1
      const shakeY = (Math.random() - 0.5) * intensity * 0.1
      const shakeZ = (Math.random() - 0.5) * intensity * 0.05

      camera.position.x = gameStore.playerPosition.x + shakeX
      camera.position.y = gameStore.playerPosition.y + shakeY
      camera.position.z = gameStore.playerPosition.z + shakeZ
    }
  })

  return null
}

// Muzzle flash component
function MuzzleFlash({ active }: { active: boolean }) {
  const { camera } = useThree()
  const lightPos = new THREE.Vector3()

  // Position light in front of camera
  camera.getWorldDirection(lightPos)
  lightPos.multiplyScalar(0.5)
  lightPos.add(camera.position)

  if (!active) return null

  return (
    <pointLight
      position={lightPos}
      intensity={5}
      distance={3}
      color="#ffffff"
      decay={3}
    />
  )
}

// First person controller
function Player() {
  const { camera } = useThree()
  const velocity = useRef(new THREE.Vector3())
  const direction = useRef(new THREE.Vector3())
  const previousRotation = useRef(new THREE.Euler(0, 0, 0))
  const mouseMoveAmount = useRef(0)

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase()
      if (key in gameStore.keys) {
        gameStore.keys[key as keyof typeof gameStore.keys] = true
      }
    }
    const handleKeyUp = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase()
      if (key in gameStore.keys) {
        gameStore.keys[key as keyof typeof gameStore.keys] = false
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    window.addEventListener('keyup', handleKeyUp)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener('keyup', handleKeyUp)
    }
  }, [])

  useFrame((_, delta) => {
    const { keys } = gameStore
    const isKeyMoving = keys.w || keys.a || keys.s || keys.d

    // Track mouse movement by comparing camera rotation
    const rotationDelta = Math.abs(camera.rotation.x - previousRotation.current.x) +
                          Math.abs(camera.rotation.y - previousRotation.current.y)

    // Decay mouse movement amount over time for smooth transitions
    mouseMoveAmount.current *= 0.8

    // Add new rotation delta (scaled up to make it more impactful)
    mouseMoveAmount.current = Math.min(mouseMoveAmount.current + rotationDelta * 20, 1)

    // Update previous rotation for next frame
    previousRotation.current.copy(camera.rotation)

    // Combine keyboard and mouse movement for total movement amount
    const isMouseMoving = mouseMoveAmount.current > 0.05
    const totalMovementAmount = Math.max(
      isKeyMoving ? 1 : 0,
      mouseMoveAmount.current
    )

    // Update time scale based on total movement (keyboard OR mouse)
    gameStore.isMoving = isKeyMoving || isMouseMoving
    gameStore.timeScale = totalMovementAmount > 0.05 ? Math.max(0.3, totalMovementAmount) : 0.02 // Almost frozen when still

    if (isKeyMoving) {
      // Get camera's forward and right vectors
      const forward = new THREE.Vector3()
      const right = new THREE.Vector3()

      camera.getWorldDirection(forward)
      forward.y = 0 // Keep movement on horizontal plane
      forward.normalize()

      right.crossVectors(forward, new THREE.Vector3(0, 1, 0)).normalize()

      // Calculate movement direction based on keys
      direction.current.set(0, 0, 0)
      if (keys.w) direction.current.add(forward)
      if (keys.s) direction.current.sub(forward)
      if (keys.a) direction.current.sub(right)
      if (keys.d) direction.current.add(right)
      direction.current.normalize()

      // Calculate new position
      velocity.current.copy(direction.current).multiplyScalar(PLAYER_SPEED * delta)
      const newX = camera.position.x + velocity.current.x
      const newZ = camera.position.z + velocity.current.z

      // Check collision with obstacles - try X and Z separately for sliding
      const obstacles = gameStore.currentLevelObstacles
      const playerY = 1.0 // Check at body height, not eye height

      // Store old position for velocity calc
      const oldX = camera.position.x
      const oldZ = camera.position.z

      // Try moving in X
      if (!checkPointCollision(newX, playerY, camera.position.z, obstacles, 0.4)) {
        camera.position.x = newX
      }
      // Try moving in Z
      if (!checkPointCollision(camera.position.x, playerY, newZ, obstacles, 0.4)) {
        camera.position.z = newZ
      }

      // Clamp to arena bounds
      camera.position.x = Math.max(-ARENA_SIZE / 2, Math.min(ARENA_SIZE / 2, camera.position.x))
      camera.position.z = Math.max(-ARENA_SIZE / 2, Math.min(ARENA_SIZE / 2, camera.position.z))

      // Track velocity for enemy aim prediction
      gameStore.playerVelocity.set(
        (camera.position.x - oldX) / delta,
        0,
        (camera.position.z - oldZ) / delta
      )
    } else {
      // Not moving - decay velocity
      gameStore.playerVelocity.multiplyScalar(0.9)
    }

    gameStore.playerPosition.copy(camera.position)
  })

  return null
}

// Bullet component - visible projectile that freezes with time
function BulletProjectile({
  bullet,
  timeScale,
}: {
  bullet: Bullet
  timeScale: number
}) {
  const meshRef = useRef<THREE.Mesh>(null)
  const trailRef = useRef<THREE.Mesh>(null)

  useFrame((_, delta) => {
    if (!meshRef.current) return

    // Move bullet based on time scale
    const movement = bullet.direction.clone().multiplyScalar(BULLET_SPEED * delta * timeScale)
    bullet.position.add(movement)

    // Update mesh position
    meshRef.current.position.copy(bullet.position)

    // Update trail position (slightly behind bullet)
    if (trailRef.current) {
      const trailPos = bullet.position.clone().sub(bullet.direction.clone().multiplyScalar(0.3))
      trailRef.current.position.copy(trailPos)
      trailRef.current.lookAt(bullet.position)
    }
  })

  // Check if bullet exceeded max range
  const distanceTraveled = bullet.position.distanceTo(bullet.spawnPosition)
  if (distanceTraveled > BULLET_MAX_DISTANCE) {
    return null
  }

  return (
    <group>
      {/* Main bullet */}
      <mesh ref={meshRef}>
        <sphereGeometry args={[0.1, 8, 8]} />
        <meshStandardMaterial
          color="#ffffff"
          emissive="#ffffff"
          emissiveIntensity={2}
        />
      </mesh>
      {/* Trail effect */}
      <mesh ref={trailRef}>
        <cylinderGeometry args={[0.03, 0.08, 0.4, 6]} />
        <meshStandardMaterial
          color="#ffffff"
          emissive="#aaaaaa"
          emissiveIntensity={1}
          transparent
          opacity={0.6}
        />
      </mesh>
    </group>
  )
}

// Particle shard component for death explosions
function ParticleShard({ particle, timeScale }: { particle: Particle; timeScale: number }) {
  const meshRef = useRef<THREE.Mesh>(null)

  useFrame((_, delta) => {
    if (!meshRef.current) return

    // Apply gravity and velocity
    particle.velocity.y -= 9.8 * delta * timeScale
    particle.position.add(
      particle.velocity.clone().multiplyScalar(delta * timeScale)
    )

    // Update rotation
    particle.rotation.x += particle.rotationVelocity.x * delta * timeScale
    particle.rotation.y += particle.rotationVelocity.y * delta * timeScale
    particle.rotation.z += particle.rotationVelocity.z * delta * timeScale

    // Update life
    particle.life -= delta * timeScale

    // Update mesh
    meshRef.current.position.copy(particle.position)
    meshRef.current.rotation.copy(particle.rotation)

    // Fade out
    const opacity = Math.max(0, particle.life / particle.maxLife)
    if (meshRef.current.material instanceof THREE.MeshStandardMaterial) {
      meshRef.current.material.opacity = opacity
    }
  })

  if (particle.life <= 0) return null

  const size = 0.15 + Math.random() * 0.15

  return (
    <mesh ref={meshRef}>
      <boxGeometry args={[size, size, size]} />
      <meshStandardMaterial
        color="#dd0000"
        emissive="#ff3333"
        emissiveIntensity={0.8}
        transparent
        opacity={1}
      />
    </mesh>
  )
}

// Bullet component - visible projectile (enemy bullets)
function BulletMesh({
  bullet,
  timeScale,
  onPlayerHit
}: {
  bullet: Bullet
  timeScale: number
  onPlayerHit: () => void
}) {
  const meshRef = useRef<THREE.Mesh>(null)
  const hasHitPlayer = useRef(false)

  useFrame((_, delta) => {
    if (!meshRef.current) return

    // Move bullet in its direction
    const movement = bullet.direction.clone().multiplyScalar(ENEMY_BULLET_SPEED * delta * timeScale)
    bullet.position.add(movement)

    // Update lifetime
    bullet.lifetime += delta * timeScale

    // Update mesh position
    meshRef.current.position.copy(bullet.position)

    // Check player collision RIGHT HERE after position update
    if (!hasHitPlayer.current) {
      const distToPlayer = bullet.position.distanceTo(gameStore.playerPosition)
      if (distToPlayer < 1.2) {
        hasHitPlayer.current = true
        onPlayerHit()
      }
    }
  })

  // Don't render if expired
  if (bullet.lifetime > BULLET_LIFETIME) return null

  // Elongated bullet shape (looks like a tracer)
  return (
    <mesh ref={meshRef} position={bullet.position.toArray()}>
      <sphereGeometry args={[0.15, 8, 8]} />
      <meshStandardMaterial
        color="#ff0000"
        emissive="#ff3333"
        emissiveIntensity={1.5}
        transparent
        opacity={0.9}
      />
      {/* Add glow effect with edges */}
      <Edges color="#ff6666" linewidth={1} />
    </mesh>
  )
}

// Enemy component - crystalline SUPERHOT style humanoid
function EnemyMesh({
  enemy,
  timeScale,
  onShoot
}: {
  enemy: Enemy;
  timeScale: number;
  onShoot: (position: THREE.Vector3, direction: THREE.Vector3) => void;
}) {
  const groupRef = useRef<THREE.Group>(null)

  useFrame((_, delta) => {
    if (!groupRef.current || enemy.dead) return

    // Update enemy's game-time alive
    enemy.gameTimeAlive += delta * timeScale

    // Move toward player (on ground plane only - no flying!)
    const direction = new THREE.Vector3()
      .subVectors(gameStore.playerPosition, groupRef.current.position)
    direction.y = 0 // Keep movement horizontal
    direction.normalize()

    groupRef.current.position.add(
      direction.multiplyScalar(ENEMY_SPEED * delta * timeScale)
    )

    // Sync group position back to enemy object for hit detection
    enemy.position.copy(groupRef.current.position)

    // Look at player (rotate only on Y axis)
    const lookPos = gameStore.playerPosition.clone()
    lookPos.y = groupRef.current.position.y
    groupRef.current.lookAt(lookPos)

    // Shooting logic - shoot periodically at player
    if (enemy.gameTimeAlive - enemy.lastShootTime >= ENEMY_SHOOT_INTERVAL) {
      enemy.lastShootTime = enemy.gameTimeAlive

      // Bullet spawns from chest height
      const shootPosition = groupRef.current.position.clone()
      shootPosition.y = 1.5

      // Calculate distance to player for lead prediction
      const distanceToPlayer = shootPosition.distanceTo(gameStore.playerPosition)
      const bulletTravelTime = distanceToPlayer / ENEMY_BULLET_SPEED

      // Predict where player will be (lead the shot)
      const predictedPosition = gameStore.playerPosition.clone().add(
        gameStore.playerVelocity.clone().multiplyScalar(bulletTravelTime * 0.7) // 70% prediction (not perfect aim)
      )

      // Add slight random spread for variety (not too much - they should be dangerous)
      predictedPosition.x += (Math.random() - 0.5) * 0.8
      predictedPosition.z += (Math.random() - 0.5) * 0.8

      // Calculate direction FROM shoot position TO predicted position (not from feet!)
      const shootDirection = new THREE.Vector3()
        .subVectors(predictedPosition, shootPosition)
        .normalize()

      // Offset spawn position forward past enemy body
      shootPosition.add(shootDirection.clone().multiplyScalar(1.2))

      onShoot(shootPosition, shootDirection)
    }
  })

  // Don't render if dead (particles handle death visual)
  if (enemy.dead) return null

  // Shared material for crystalline look
  const bodyMaterial = (
    <meshStandardMaterial
      color="#dd0000"
      emissive="#660000"
      emissiveIntensity={0.6}
      transparent
      opacity={0.85}
      metalness={0.3}
      roughness={0.4}
    />
  )

  return (
    <group ref={groupRef} position={enemy.position.toArray()}>
      {/* Head */}
      <mesh position={[0, 1.85, 0]} castShadow>
        <boxGeometry args={[0.35, 0.4, 0.35]} />
        {bodyMaterial}
        <Edges color="#ff3333" linewidth={2} />
      </mesh>

      {/* Torso */}
      <mesh position={[0, 1.3, 0]} castShadow>
        <boxGeometry args={[0.6, 0.8, 0.3]} />
        {bodyMaterial}
        <Edges color="#ff3333" linewidth={2} />
      </mesh>

      {/* Left Arm */}
      <mesh position={[-0.45, 1.3, 0]} rotation={[0, 0, 0.2]} castShadow>
        <boxGeometry args={[0.2, 0.7, 0.2]} />
        {bodyMaterial}
        <Edges color="#ff3333" linewidth={2} />
      </mesh>

      {/* Right Arm - extended forward (holding gun) */}
      <mesh position={[0.45, 1.4, -0.3]} rotation={[1.4, 0, -0.2]} castShadow>
        <boxGeometry args={[0.2, 0.7, 0.2]} />
        {bodyMaterial}
        <Edges color="#ff3333" linewidth={2} />
      </mesh>

      {/* Pelvis */}
      <mesh position={[0, 0.8, 0]} castShadow>
        <boxGeometry args={[0.5, 0.3, 0.25]} />
        {bodyMaterial}
        <Edges color="#ff3333" linewidth={2} />
      </mesh>

      {/* Left Leg */}
      <mesh position={[-0.18, 0.45, 0]} castShadow>
        <boxGeometry args={[0.22, 0.9, 0.22]} />
        {bodyMaterial}
        <Edges color="#ff3333" linewidth={2} />
      </mesh>

      {/* Right Leg */}
      <mesh position={[0.18, 0.45, 0]} castShadow>
        <boxGeometry args={[0.22, 0.9, 0.22]} />
        {bodyMaterial}
        <Edges color="#ff3333" linewidth={2} />
      </mesh>
    </group>
  )
}

// Obstacle components
function Pillar({ position, rotation = 0 }: { position: [number, number, number]; rotation?: number }) {
  return (
    <mesh position={[position[0], 2, position[2]]} rotation={[0, rotation, 0]} castShadow receiveShadow>
      <cylinderGeometry args={[0.8, 0.8, 4, 8]} />
      <meshStandardMaterial color="#2a2a2a" metalness={0.2} roughness={0.8} />
      <Edges color="#444444" linewidth={1} />
    </mesh>
  )
}

function Wall({ position, size = [1, 4, 6], rotation = 0 }: { position: [number, number, number]; size?: [number, number, number]; rotation?: number }) {
  return (
    <mesh position={[position[0], size[1] / 2, position[2]]} rotation={[0, rotation, 0]} castShadow receiveShadow>
      <boxGeometry args={size} />
      <meshStandardMaterial color="#2a2a2a" metalness={0.1} roughness={0.9} />
      <Edges color="#444444" linewidth={1} />
    </mesh>
  )
}

function Cover({ position, rotation = 0 }: { position: [number, number, number]; rotation?: number }) {
  // Low wall for crouching behind (chest-height)
  return (
    <mesh position={[position[0], 0.6, position[2]]} rotation={[0, rotation, 0]} castShadow receiveShadow>
      <boxGeometry args={[3, 1.2, 0.4]} />
      <meshStandardMaterial color="#333333" metalness={0.15} roughness={0.85} />
      <Edges color="#555555" linewidth={1} />
    </mesh>
  )
}

function Platform({ position, size = [4, 0.5, 4] }: { position: [number, number, number]; size?: [number, number, number] }) {
  return (
    <mesh position={[position[0], position[1] + size[1] / 2, position[2]]} castShadow receiveShadow>
      <boxGeometry args={size} />
      <meshStandardMaterial color="#252525" metalness={0.2} roughness={0.8} />
      <Edges color="#444444" linewidth={1} />
    </mesh>
  )
}

function Crate({ position, rotation = 0 }: { position: [number, number, number]; rotation?: number }) {
  return (
    <mesh position={[position[0], 0.5, position[2]]} rotation={[0, rotation + Math.random() * 0.3, 0]} castShadow receiveShadow>
      <boxGeometry args={[1, 1, 1]} />
      <meshStandardMaterial color="#3a3a3a" metalness={0.1} roughness={0.9} />
      <Edges color="#555555" linewidth={1} />
    </mesh>
  )
}

// Render obstacle based on type
function ObstacleRenderer({ obstacle }: { obstacle: Obstacle }) {
  const { type, position, size, rotation } = obstacle

  switch (type) {
    case 'pillar':
      return <Pillar position={position} rotation={rotation} />
    case 'wall':
      return <Wall position={position} size={size} rotation={rotation} />
    case 'cover':
      return <Cover position={position} rotation={rotation} />
    case 'platform':
      return <Platform position={position} size={size} />
    case 'crate':
      return <Crate position={position} rotation={rotation} />
    default:
      return null
  }
}

// Floor and environment
function Arena({ level }: { level: Level }) {
  const arenaSize = level.arenaSize || ARENA_SIZE

  return (
    <>
      {/* Floor */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0, 0]} receiveShadow>
        <planeGeometry args={[arenaSize, arenaSize]} />
        <meshStandardMaterial color="#1a1a1a" />
      </mesh>

      {/* Grid lines on floor */}
      <gridHelper args={[arenaSize, 30, '#333333', '#222222']} position={[0, 0.01, 0]} />

      {/* Boundary walls (subtle) */}
      {[
        { pos: [0, 2, -arenaSize / 2] as const, rot: [0, 0, 0] as const },
        { pos: [0, 2, arenaSize / 2] as const, rot: [0, Math.PI, 0] as const },
        { pos: [-arenaSize / 2, 2, 0] as const, rot: [0, Math.PI / 2, 0] as const },
        { pos: [arenaSize / 2, 2, 0] as const, rot: [0, -Math.PI / 2, 0] as const },
      ].map((wall, i) => (
        <mesh key={`boundary-${i}`} position={wall.pos} rotation={wall.rot}>
          <planeGeometry args={[arenaSize, 4]} />
          <meshStandardMaterial color="#0a0a0a" transparent opacity={0.5} />
        </mesh>
      ))}

      {/* Level obstacles */}
      {level.obstacles.map((obstacle, i) => (
        <ObstacleRenderer key={`obstacle-${i}`} obstacle={obstacle} />
      ))}
    </>
  )
}

// Bullet collision detection - uses capsule hitbox for humanoid enemies
function BulletCollision({
  bullets,
  enemies,
  onHit
}: {
  bullets: Bullet[]
  enemies: Enemy[]
  onHit: (bulletId: number, enemyId: number, position: THREE.Vector3) => void
}) {
  useFrame(() => {
    for (const bullet of bullets) {
      // Skip enemy bullets for enemy collision (they shouldn't hit each other)
      if (bullet.fromEnemy) continue

      for (const enemy of enemies) {
        if (enemy.dead) continue

        // Capsule collision: check horizontal distance and vertical bounds
        // Enemy is ~2 units tall (from y=0 to y=2 relative to position)
        const horizontalDist = Math.sqrt(
          Math.pow(bullet.position.x - enemy.position.x, 2) +
          Math.pow(bullet.position.z - enemy.position.z, 2)
        )

        const bulletY = bullet.position.y
        const enemyBottom = enemy.position.y
        const enemyTop = enemy.position.y + 2.0 // Enemy is 2 units tall

        // Hit if within horizontal radius AND within vertical bounds
        const hitRadius = 0.5 // Body width
        const withinHorizontal = horizontalDist < hitRadius
        const withinVertical = bulletY >= enemyBottom && bulletY <= enemyTop

        if (withinHorizontal && withinVertical) {
          onHit(bullet.id, enemy.id, bullet.position.clone())
          return // Exit early after first hit
        }
      }
    }
  })

  return null
}

// Bullet-obstacle collision detection
function BulletObstacleCollision({
  bullets,
  onObstacleHit
}: {
  bullets: Bullet[]
  onObstacleHit: (bulletId: number) => void
}) {
  useFrame(() => {
    const obstacles = gameStore.currentLevelObstacles
    for (const bullet of bullets) {
      if (checkBulletCollision(bullet, obstacles)) {
        onObstacleHit(bullet.id)
      }
    }
  })

  return null
}

// Shooting mechanics - now spawns projectiles instead of instant hitscan
function Shooting({
  onShoot,
}: {
  onShoot: (position: THREE.Vector3, direction: THREE.Vector3) => void
}) {
  const { camera } = useThree()

  useEffect(() => {
    const handleClick = () => {
      // Get camera position and direction
      const position = camera.position.clone()
      const direction = new THREE.Vector3()
      camera.getWorldDirection(direction)

      // Spawn bullet slightly in front of camera
      const spawnPos = position.clone().add(direction.clone().multiplyScalar(0.5))

      onShoot(spawnPos, direction)
    }

    window.addEventListener('click', handleClick)
    return () => window.removeEventListener('click', handleClick)
  }, [camera, onShoot])

  return null
}

// Collision detection for player death
function CollisionDetection({
  enemies,
  bullets,
  onCollision,
  onDanger,
}: {
  enemies: Enemy[]
  bullets: Bullet[]
  onCollision: () => void
  onDanger: (danger: number) => void
}) {
  const deathTriggered = useRef(false)

  useFrame(() => {
    if (deathTriggered.current) return

    let closestDistance = Infinity

    // Check enemy collisions
    for (const enemy of enemies) {
      if (enemy.dead) continue

      // Calculate horizontal distance (ignore Y axis for more forgiving collision)
      const playerPos = gameStore.playerPosition.clone()
      const enemyPos = enemy.position.clone()
      playerPos.y = 0
      enemyPos.y = 0

      const distance = enemyPos.distanceTo(playerPos)
      closestDistance = Math.min(closestDistance, distance)

      // Death threshold - enemy body is 0.8 wide, so 2.0 gives reasonable collision
      if (distance < 2.0) {
        deathTriggered.current = true
        onCollision()
        break
      }
    }

    // Check bullet collisions (enemy bullets hitting player)
    for (const bullet of bullets) {
      if (!bullet.fromEnemy) continue // Only check enemy bullets

      // Simple 3D distance check with generous radius
      const distance = bullet.position.distanceTo(gameStore.playerPosition)
      closestDistance = Math.min(closestDistance, distance)

      // Hit if within 1.5 units (generous hitbox)
      if (distance < 1.5) {
        deathTriggered.current = true
        onCollision()
        break
      }
    }

    // Calculate danger level for visual feedback (0 to 1)
    // Starts showing danger at 8 units, maxes at 3 units
    const dangerLevel = closestDistance < 8
      ? Math.max(0, Math.min(1, (8 - closestDistance) / 5))
      : 0

    onDanger(dangerLevel)
  })

  return null
}

// Particle system manager
function ParticleSystem({ particles, timeScale }: { particles: Particle[]; timeScale: number }) {
  return (
    <>
      {particles.map((particle) => (
        <ParticleShard key={particle.id} particle={particle} timeScale={timeScale} />
      ))}
    </>
  )
}

// Main game scene
function GameScene({
  gameState,
  setGameState,
}: {
  gameState: GameState
  setGameState: React.Dispatch<React.SetStateAction<GameState>>
}) {
  const controlsRef = useRef<any>(null)
  const [timeScale, setTimeScale] = useState(0.02)
  const [dangerLevel, setDangerLevel] = useState(0)
  const [dying, setDying] = useState(false)
  const deathTimer = useRef<number | null>(null)

  // Update time scale
  useFrame(() => {
    setTimeScale(gameStore.timeScale)
  })

  // Decay screen shake
  useFrame((_, delta) => {
    if (gameState.screenShake > 0) {
      setGameState((prev) => ({
        ...prev,
        screenShake: Math.max(0, prev.screenShake - delta * 5),
      }))
    }
  })

  // Auto-disable muzzle flash
  useEffect(() => {
    if (gameState.muzzleFlash) {
      const timeout = setTimeout(() => {
        setGameState((prev) => ({ ...prev, muzzleFlash: false }))
      }, 50)
      return () => clearTimeout(timeout)
    }
  }, [gameState.muzzleFlash, setGameState])

  const handleDanger = useCallback((danger: number) => {
    setDangerLevel(danger)
  }, [])

  const handleDeath = useCallback(() => {
    if (dying) return // Prevent multiple triggers

    setDying(true)

    // Slow-mo death sequence
    gameStore.timeScale = 0.1

    // After 1 second of slow-mo, show game over
    deathTimer.current = window.setTimeout(() => {
      setGameState((prev) => ({ ...prev, gameOver: true }))
      setDying(false)
      if (controlsRef.current) {
        controlsRef.current.unlock()
      }
    }, 1000)
  }, [setGameState, dying])

  const handleShoot = useCallback((position: THREE.Vector3, direction: THREE.Vector3) => {
    const newBullet: Bullet = {
      id: Date.now() + Math.random(),
      position: position.clone(),
      direction: direction.clone(),
      spawnPosition: position.clone(),
      lifetime: 0,
      fromEnemy: false,
    }

    setGameState((prev) => ({
      ...prev,
      bullets: [...prev.bullets, newBullet],
      muzzleFlash: true,
      screenShake: Math.min(prev.screenShake + 0.15, 1),
    }))
  }, [setGameState])

  const handleBulletHit = useCallback((bulletId: number, enemyId: number, position: THREE.Vector3) => {
    setGameState((prev) => {
      const enemy = prev.enemies.find(e => e.id === enemyId)
      if (!enemy || enemy.dead) return prev

      // Create particle explosion
      const particleCount = 20
      const newParticles: Particle[] = []

      for (let i = 0; i < particleCount; i++) {
        const velocity = new THREE.Vector3(
          (Math.random() - 0.5) * 8,
          Math.random() * 5 + 3,
          (Math.random() - 0.5) * 8
        )

        newParticles.push({
          id: Date.now() + Math.random(),
          position: position.clone(),
          velocity,
          rotation: new THREE.Euler(
            Math.random() * Math.PI * 2,
            Math.random() * Math.PI * 2,
            Math.random() * Math.PI * 2
          ),
          rotationVelocity: new THREE.Euler(
            (Math.random() - 0.5) * 10,
            (Math.random() - 0.5) * 10,
            (Math.random() - 0.5) * 10
          ),
          life: 1.5,
          maxLife: 1.5,
        })
      }

      return {
        ...prev,
        bullets: prev.bullets.filter(b => b.id !== bulletId),
        enemies: prev.enemies.map((e) =>
          e.id === enemyId ? { ...e, dead: true, deathTime: Date.now(), deathPosition: position } : e
        ),
        kills: prev.kills + 1,
        particles: [...prev.particles, ...newParticles],
        screenShake: Math.min(prev.screenShake + 0.3, 1),
      }
    })
  }, [setGameState])

  const handleEnemyShoot = useCallback((position: THREE.Vector3, direction: THREE.Vector3) => {
    const newBullet: Bullet = {
      id: Date.now() + Math.random(),
      position: position.clone(),
      direction: direction.clone(),
      spawnPosition: position.clone(),
      lifetime: 0,
      fromEnemy: true, // Enemy bullet!
    }

    setGameState((prev) => ({
      ...prev,
      bullets: [...prev.bullets, newBullet],
    }))
  }, [setGameState])

  // Handle bullet hitting obstacle (remove bullet)
  const handleObstacleHit = useCallback((bulletId: number) => {
    setGameState((prev) => ({
      ...prev,
      bullets: prev.bullets.filter(b => b.id !== bulletId),
    }))
  }, [setGameState])

  // Get current level
  const currentLevel = LEVELS[gameState.currentLevel] || LEVELS[0]

  // Spawn enemies from level spawn points
  useEffect(() => {
    const aliveEnemies = gameState.enemies.filter((e) => !e.dead).length

    if (aliveEnemies === 0 && gameState.started && !gameState.gameOver) {
      // Next wave
      const newWave = gameState.wave + 1
      const level = LEVELS[gameState.currentLevel] || LEVELS[0]
      const spawns = level.enemySpawns

      // Pick spawn points for this wave (more enemies each wave)
      const enemyCount = Math.min(2 + newWave, spawns.length)
      const shuffledSpawns = [...spawns].sort(() => Math.random() - 0.5)

      const newEnemies: Enemy[] = []
      for (let i = 0; i < enemyCount; i++) {
        const spawn = shuffledSpawns[i % spawns.length]
        // Add some randomness to spawn position
        const offset = new THREE.Vector3(
          (Math.random() - 0.5) * 2,
          0,
          (Math.random() - 0.5) * 2
        )
        newEnemies.push({
          id: Date.now() + i,
          position: new THREE.Vector3(
            spawn.position[0] + offset.x,
            0,
            spawn.position[2] + offset.z
          ),
          dead: false,
          lastShootTime: 0,
          gameTimeAlive: 0,
        })
      }

      setGameState((prev) => ({
        ...prev,
        wave: newWave,
        enemies: [...prev.enemies.filter((e) => e.dead), ...newEnemies],
      }))
    }
  }, [gameState.enemies, gameState.wave, gameState.started, gameState.gameOver, gameState.currentLevel, setGameState])

  // Clean up old dead enemies, particles, and out-of-range bullets
  useEffect(() => {
    const cleanup = setInterval(() => {
      setGameState((prev) => ({
        ...prev,
        enemies: prev.enemies.filter(
          (e) => !e.dead || (e.deathTime && Date.now() - e.deathTime < 2000)
        ),
        particles: prev.particles.filter((p) => p.life > 0),
        bullets: prev.bullets.filter((b) => b.position.distanceTo(b.spawnPosition) < BULLET_MAX_DISTANCE),
      }))
    }, 1000)
    return () => clearInterval(cleanup)
  }, [setGameState])

  // Cleanup death timer on unmount
  useEffect(() => {
    return () => {
      if (deathTimer.current !== null) {
        clearTimeout(deathTimer.current)
      }
    }
  }, [])

  return (
    <>
      {/* Camera controls */}
      <PointerLockControls ref={controlsRef} />

      {/* Screen shake effect */}
      <ScreenShake intensity={gameState.screenShake} />

      {/* Lighting */}
      <ambientLight intensity={0.3} />
      <directionalLight
        position={[10, 20, 10]}
        intensity={1}
        castShadow
        shadow-mapSize={[2048, 2048]}
      />
      <pointLight position={[0, 10, 0]} intensity={0.5} color="#ff6666" />

      {/* Muzzle flash */}
      <MuzzleFlash active={gameState.muzzleFlash} />

      {/* Environment */}
      <Arena level={currentLevel} />

      {/* Player */}
      <Player />

      {/* Enemies */}
      {gameState.enemies.map((enemy) => (
        <EnemyMesh key={enemy.id} enemy={enemy} timeScale={timeScale} onShoot={handleEnemyShoot} />
      ))}

      {/* Particles */}
      <ParticleSystem particles={gameState.particles} timeScale={timeScale} />

      {/* Bullets */}
      {gameState.bullets.map((bullet) =>
        bullet.fromEnemy ? (
          <BulletMesh
            key={bullet.id}
            bullet={bullet}
            timeScale={timeScale}
            onPlayerHit={handleDeath}
          />
        ) : (
          <BulletProjectile
            key={bullet.id}
            bullet={bullet}
            timeScale={timeScale}
          />
        )
      )}

      {/* Bullet collision detection */}
      <BulletCollision
        bullets={gameState.bullets}
        enemies={gameState.enemies}
        onHit={handleBulletHit}
      />

      {/* Bullet-obstacle collision */}
      <BulletObstacleCollision
        bullets={gameState.bullets}
        onObstacleHit={handleObstacleHit}
      />

      {/* Shooting */}
      <Shooting onShoot={handleShoot} />

      {/* Collision */}
      <CollisionDetection
        enemies={gameState.enemies}
        bullets={gameState.bullets}
        onCollision={handleDeath}
        onDanger={handleDanger}
      />

      {/* Fog for atmosphere */}
      <fog attach="fog" args={['#000000', 10, 40]} />

      {/* Danger overlay - red vignette when enemies are close */}
      {dangerLevel > 0 && (
        <mesh position={[0, 0, -0.5]}>
          <planeGeometry args={[2, 2]} />
          <meshBasicMaterial
            color="#ff0000"
            transparent
            opacity={dangerLevel * 0.5}
            depthTest={false}
          />
        </mesh>
      )}
    </>
  )
}

// Time indicator component (must be inside Canvas)
function TimeIndicator() {
  useFrame(() => {
    // This component just exists to sync gameStore updates with React's render cycle
  })

  return null
}

// UI overlay for time indicator (outside Canvas)
function TimeIndicatorUI({ started }: { started: boolean }) {
  const [isMoving, setIsMoving] = useState(false)

  useEffect(() => {
    if (!started) return
    const interval = setInterval(() => {
      setIsMoving(gameStore.isMoving)
    }, 50)
    return () => clearInterval(interval)
  }, [started])

  if (!started) return null

  return (
    <div className="time-indicator">
      {isMoving ? 'TIME FLOWS' : 'TIME FROZEN'}
    </div>
  )
}

function App() {
  const [gameState, setGameState] = useState<GameState>({
    enemies: [],
    kills: 0,
    wave: 0,
    gameOver: false,
    started: false,
    particles: [],
    bullets: [],
    muzzleFlash: false,
    screenShake: 0,
    currentLevel: 0,
  })

  const currentLevel = LEVELS[gameState.currentLevel] || LEVELS[0]

  const startGame = (levelIndex: number = 0) => {
    const level = LEVELS[levelIndex] || LEVELS[0]
    // Set player position from level spawn
    gameStore.playerPosition.set(
      level.playerSpawn[0],
      level.playerSpawn[1],
      level.playerSpawn[2]
    )
    gameStore.keys = { w: false, a: false, s: false, d: false }
    // Set obstacles for collision detection
    gameStore.currentLevelObstacles = level.obstacles

    setGameState({
      enemies: [],
      kills: 0,
      wave: 0,
      gameOver: false,
      started: true,
      particles: [],
      bullets: [],
      muzzleFlash: false,
      screenShake: 0,
      currentLevel: levelIndex,
    })
  }

  const restartGame = () => {
    startGame(gameState.currentLevel)
  }

  const nextLevel = () => {
    const next = (gameState.currentLevel + 1) % LEVELS.length
    startGame(next)
  }

  return (
    <>
      {/* Start screen */}
      {!gameState.started && (
        <div className="start-screen">
          <h1>SUPERHOT</h1>
          <p>TIME MOVES ONLY WHEN YOU MOVE</p>
          <div style={{ display: 'flex', gap: 20, marginBottom: 20 }}>
            {LEVELS.map((level, i) => (
              <button
                key={i}
                onClick={() => startGame(i)}
                style={{
                  background: 'transparent',
                  border: '2px solid #ff3333',
                  color: '#ff3333',
                  padding: '15px 30px',
                  fontSize: '14px',
                  fontFamily: "'Courier New', monospace",
                  cursor: 'pointer',
                  letterSpacing: '2px',
                  transition: 'all 0.2s',
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.background = '#ff3333'
                  e.currentTarget.style.color = 'black'
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.background = 'transparent'
                  e.currentTarget.style.color = '#ff3333'
                }}
              >
                {level.name}
              </button>
            ))}
          </div>
          <div style={{ marginTop: 20, color: 'rgba(255,255,255,0.3)', fontSize: 12 }}>
            WASD to move | MOUSE to look | CLICK to shoot
          </div>
        </div>
      )}

      {/* Game over screen */}
      {gameState.gameOver && (
        <div className="game-over">
          <h1>DEAD</h1>
          <p style={{ marginBottom: 10, color: 'rgba(255,255,255,0.5)', fontSize: 14 }}>
            {currentLevel.name}
          </p>
          <p style={{ marginBottom: 20 }}>
            Wave {gameState.wave} | {gameState.kills} kills
          </p>
          <div style={{ display: 'flex', gap: 15 }}>
            <button onClick={restartGame}>RETRY</button>
            <button onClick={nextLevel} style={{ opacity: 0.7 }}>NEXT LEVEL</button>
          </div>
        </div>
      )}

      {/* HUD */}
      {gameState.started && !gameState.gameOver && (
        <>
          <div className="crosshair" />
          <div className="ui-overlay">
            <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.5)', marginBottom: 5 }}>
              {currentLevel.name.toUpperCase()}
            </div>
            <div>WAVE {gameState.wave}</div>
            <div>KILLS {gameState.kills}</div>
          </div>
          <div className="controls-hint">
            WASD move | MOUSE look | CLICK shoot
          </div>
        </>
      )}

      {/* Time indicator */}
      <TimeIndicatorUI started={gameState.started && !gameState.gameOver} />

      {/* 3D Canvas */}
      <Canvas
        shadows
        camera={{ fov: 75, near: 0.1, far: 1000, position: [0, 1.6, 0] }}
        style={{ background: '#000' }}
      >
        <GameScene gameState={gameState} setGameState={setGameState} />
        <TimeIndicator />
      </Canvas>
    </>
  )
}

export default App
