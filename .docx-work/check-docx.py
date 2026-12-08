import zipfile, sys
z = zipfile.ZipFile(r'e:\girlfriend\PLC-MES对接错误处理手册_1号工作站_20261206.docx')
media = [n for n in z.namelist() if n.startswith('word/media/')]
print(f'Total media files in docx: {len(media)}')
for m in media:
    info = z.getinfo(m)
    print(f'  {m} ({info.file_size//1024}KB)')
doc_xml = z.read('word/document.xml').decode('utf-8')
keywords = ['H06', 'H07', 'H09', 'H10', '没有待取料', '没有找到待放料', '没有待放料的取料组', 'PickMaterial3', 'FigureH']
for kw in keywords:
    c = doc_xml.count(kw)
    print(f'  [{kw}] x{c}')
xml_size = len(z.read('word/document.xml'))
print(f'document.xml size: {xml_size//1024}KB')
z.close()
print('OK')
