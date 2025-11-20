// Small script to POST a generated image to /api/detect to validate the YOLO backend
const fetch = require('node-fetch')
const FormData = require('form-data')
const Jimp = require('jimp')

const URL = 'http://localhost:3001/api/detect'

async function run() {
  try {
    // create a simple 640x640 red image
    const img = new Jimp(640, 640, 0xff0000ff)
    const buf = await img.getBufferAsync(Jimp.MIME_JPEG)

    const form = new FormData()
    form.append('image', buf, { filename: 'test.jpg', contentType: 'image/jpeg' })

    console.log('Posting test image to', URL)
    const res = await fetch(URL, { method: 'POST', body: form })
    console.log('Status:', res.status)
    const j = await res.json().catch(() => null)
    console.log('Response:', j ? (j.output ? `output dims=${j.output.dims}` : JSON.stringify(j).slice(0,200)) : '<no json>')
  } catch (e) {
    console.error('test_detect error', e)
    process.exit(1)
  }
}

run()
