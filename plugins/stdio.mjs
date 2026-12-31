import { connect } from 'node:net';
const link = connect(process.argv[2]);
link.on('error', () => process.exit(1));
link.on('close', () => process.exit(0));
process.stdin.pipe(link).pipe(process.stdout);
