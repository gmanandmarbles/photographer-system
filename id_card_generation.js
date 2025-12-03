const fs = require('fs');
const bwipjs = require('bwip-js');

// Sample people data
const people = [
    { name: 'Alice Johnson', picture: './photos/alice.jpg', code: 'A123' },
    { name: 'Bob Smith', picture: './photos/bob.jpg', code: 'B456' },
];

// Config
const config = {
    cardWidth: 400,  // SVG units
    cardHeight: 240,
    cornerRadius: 10,
    logoPath: './school_logo.png'
};

// Convert image to Base64
function imageToBase64(path) {
    if (!fs.existsSync(path)) return null;
    const ext = path.split('.').pop();
    const data = fs.readFileSync(path).toString('base64');
    return `data:image/${ext};base64,${data}`;
}

// Generate barcode as Base64 PNG
async function generateBarcodeBase64(code) {
    const buffer = await bwipjs.toBuffer({
        bcid: 'code39',
        text: code,
        scale: 3,
        height: 40,
        includetext: true,
        textxalign: 'center',
    });
    return `data:image/png;base64,${buffer.toString('base64')}`;
}

// Create SVG string for one ID card
async function createSVG(person, index) {
    const logoBase64 = imageToBase64(config.logoPath);
    const photoBase64 = imageToBase64(person.picture);
    const barcodeBase64 = await generateBarcodeBase64(person.code);

    const svg = `
<svg width="${config.cardWidth}" height="${config.cardHeight}" xmlns="http://www.w3.org/2000/svg">
    <!-- Card background -->
    <rect x="0" y="0" width="${config.cardWidth}" height="${config.cardHeight}" rx="${config.cornerRadius}" ry="${config.cornerRadius}" fill="#ffffff" stroke="#000000" stroke-width="2"/>
    
    <!-- School Logo -->
    ${logoBase64 ? `<image href="${logoBase64}" x="10" y="10" width="60" height="60"/>` : ''}

    <!-- Person Photo -->
    ${photoBase64 ? `<image href="${photoBase64}" x="80" y="10" width="80" height="100"/>` : ''}

    <!-- Barcode -->
    <image href="${barcodeBase64}" x="80" y="120" width="200" height="50"/>

    <!-- Name Text -->
    <text x="180" y="50" font-family="Arial" font-size="18" font-weight="bold">${person.name}</text>
</svg>
`;

    const filename = `idcard_${index + 1}.svg`;
    fs.writeFileSync(filename, svg);
    console.log(`Generated ${filename}`);
}

// Generate SVGs for all people
async function generateAllSVGs() {
    for (let i = 0; i < people.length; i++) {
        await createSVG(people[i], i);
    }
}

generateAllSVGs().catch(console.error);
