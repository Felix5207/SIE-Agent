import {startServer} from './app.mjs';

const {url}=await startServer();
console.log(`SIE-Agent ready at ${url} (${process.env.NODE_ENV||'development'})`);
