// Turns the icon and splash drawings (*.svg) into the PNG files @capacitor/assets reads. Run by mobile/icons.sh.
import sharp from 'sharp'
import { readdirSync } from 'node:fs'

for (const svg of readdirSync('assets').filter((f) => f.endsWith('.svg'))) {
  await sharp(`assets/${svg}`, { density: 144 }).png().toFile(`assets/${svg.replace('.svg', '.png')}`)
  console.log('drew', svg.replace('.svg', '.png'))
}
