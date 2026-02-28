# API ডকুমেন্টেশন (বাংলা উদাহরণসহ)

## বেস URL
- ডেভেলপমেন্ট: http://localhost:4000

## হেলথ চেক
- GET /api/health
- রেসপন্স
```json
{ "ok": true }
```

## চ্যাপ্টার তৈরি
- POST /api/chapters
- বডি
```json
{ "chapterName": "নিউটনীয় বলবিদ্যা", "chapterNumber": 4, "totalPages": 70 }
```
- রেসপন্স: চ্যাপ্টার অবজেক্ট

## চ্যাপ্টার তালিকা
- GET /api/chapters

## চ্যাপ্টার ডিটেইল
- GET /api/chapters/:id

## পাঠ তালিকা আপডেট
- POST /api/chapters/:id/lessons
- বডি
```json
{ "lessonNames": ["বলের স্বজ্ঞাতমূলক ধারণা", "নিউটনের তৃতীয় গতিসূত্র"] }
```

## ছবি আপলোড (বাল্ক)
- POST /api/chapters/:id/images
- Content-Type: multipart/form-data
- ফিল্ড: images (একাধিক ফাইল)
- ঐচ্ছিক ফিল্ড: startingPage (যেমন 1 বা 10)

## চ্যাপ্টার ছবি তালিকা
- GET /api/chapters/:id/images

## ছবি রিট্রিভ
- GET /api/images/:id

## ছবি রোটেশন আপডেট
- PATCH /api/images/:id
- বডি
```json
{ "rotation": 90 }
```

## ছবি ডিলিট
- DELETE /api/images/:id

## ছবি রিঅর্ডার
- PATCH /api/chapters/:id/images/reorder
- বডি
```json
{ "orderedIds": ["imageId1", "imageId2"] }
```

## OCR প্রসেস শুরু
- POST /api/chapters/:id/process/ocr

## স্ট্রাকচারিং প্রসেস শুরু
- POST /api/chapters/:id/process/structure

## রিয়েল-টাইম স্ট্যাটাস
- GET /api/chapters/:id/status
- রেসপন্স (উদাহরণ)
```json
{
  "chapter": { "processing": { "ocrProgress": 45, "structureProgress": 10 } },
  "images": { "total": 70, "done": 32, "failed": 1, "processing": 2 }
}
```

## OCR টেক্সট এক্সপোর্ট
- GET /api/chapters/:id/ocr-text

## JSON আউটপুট দেখুন
- GET /api/chapters/:id/json

## JSON সেভ
- PATCH /api/chapters/:id/json
- বডি
```json
{ "json": "{...}" }
```

## JSON ডাউনলোড
- GET /api/chapters/:id/json/download
