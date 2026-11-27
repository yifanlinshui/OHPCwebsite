import { makeConfig } from '../server/config.mjs';
import { openDatabase } from '../server/db.mjs';
import { audit } from '../server/domain.mjs';
const args=process.argv.slice(2);const email=args[args.indexOf('--email')+1];const role=args.includes('--role')?args[args.indexOf('--role')+1]:'admin';
if(!args.includes('--email')||!email||!['admin','reviewer','editor','user'].includes(role)){console.error('用法：npm run admin -- --email 已注册邮箱 [--role admin|reviewer|editor|user]');process.exit(1);}
const config=makeConfig();const db=openDatabase(config);const user=db.prepare('SELECT * FROM users WHERE email=?').get(email.toLowerCase());
if(!user){console.error('账号尚未注册，请先在网站创建账号。');db.close();process.exit(1);}
db.prepare('UPDATE users SET role=? WHERE id=?').run(role,user.id);db.prepare('DELETE FROM sessions WHERE user_id=?').run(user.id);audit(db,config,null,'operator.role',user.id,{role});db.close();console.log(`已将 ${email} 设置为 ${role}。请重新登录。`);
