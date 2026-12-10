import {startServer} from './app.mjs';

const production=process.env.NODE_ENV==='production'||process.argv.includes('--production');
const {url}=await startServer({production});
console.log(`SIE-Agent ready at ${url} (${production?'production':'development'})`);
