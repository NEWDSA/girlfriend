import zipfile
import xml.etree.ElementTree as ET
import re
import sys

p = r'e:\girlfriend\PLC-MES对接错误处理手册_1号工作站_20261206.docx'
W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'

with zipfile.ZipFile(p) as z:
    bad = z.testzip()
    print('ZIP test:', 'OK' if bad is None else f'BAD {bad}')
    xml = z.read('word/document.xml')

root = ET.fromstring(xml)
body = root.find(W + 'body')

paras = []
tables = 0
for el in body.iter():
    if el.tag == W + 'tbl':
        tables += 1

for para in root.iter(W + 'p'):
    texts = []
    for t in para.iter(W + 't'):
        texts.append(t.text or '')
    s = ''.join(texts).strip()
    if s:
        paras.append(s)

full = '\n'.join(paras)
print('paragraphs(non-empty):', len(paras))
print('tables:', tables)
print('chars:', len(full))

checks = [
    'PLC-MES 对接错误处理手册',
    '一、快速定位',
    '二、对接模型、握手规则与真实业务配置',
    '三、1#工作站已确认的产线与点位绑定',
    '四、对接错误现象与处理方法',
    '五、历史实际错误案例复盘',
    '六、现场标准作业与取证模板',
    '七、待现场确认事项清单',
    'H10',
    'DBX160.0',
    '没有待取料的工序',
    '本组有产品不能放到 面层二层',
    '面层二层24号挂钩上没有待放料的取料组',
    'Duplicate tag not allowed OP01_Station_Type',
    'V1.1',
]
for c in checks:
    print(('PASS' if c in full else 'FAIL'), c)

bad_entities = re.findall(r'&#x[0-9A-Fa-f]+;', full)
print('literal XML entities:', len(bad_entities))
print('\n--- Headings ---')
for s in paras:
    if re.match(r'^[一二三四五六]、', s) or re.match(r'^附录 [AB]', s) or re.match(r'^\d+\.\d+ ', s):
        print(s[:100])
