import os

file_path = r'c:\Users\karee\OneDrive\Desktop\HireMatch edit\user-dashboard.html'

with open(file_path, 'r', encoding='utf-8', errors='ignore') as f:
    content = f.read()

# Replace corrupted strings
content = content.replace('ðŸ“', '📝')
content = content.replace('â­', '⭐')

with open(file_path, 'w', encoding='utf-8') as f:
    f.write(content)

print("Fixed user-dashboard.html")
