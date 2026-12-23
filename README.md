# azacc

## ติดตั้ง / Run (Node 22.13+)
    npm start     # http://localhost:3000
    npm test
ใช้ .env: `node --env-file=.env server.js`
Production: ตั้ง NODE_ENV=production และวางหลัง HTTPS reverse proxy

## API
POST /api/register, /api/login, /api/logout · GET /api/me
GET|POST /api/posts (?feed=following&before=ID) · DELETE /api/posts/:id
POST /api/posts/:id/like · GET|POST /api/posts/:id/comments · POST /api/users/:id/follow

## Milestones
1. (ตอนนี้) บัญชี โพสต์ ไลก์ คอมเมนต์ ติดตาม ฟีด ไทย/อังกฤษ ธีม
2. โปรไฟล์ อัปโหลดสื่อ เปลี่ยนรหัสผ่าน ยืนยันอีเมล บล็อก/รายงาน
3. Repost, Quote, Hashtag, บันทึกโพสต์, Explore, ค้นหา
4. แชทและแจ้งเตือน Real-time
5. Admin, RBAC, logging, ทดสอบเพิ่ม, deploy (PostgreSQL เมื่อต้องขยาย)
