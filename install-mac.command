#!/bin/bash
cd "$(dirname "$0")" || exit 1
node ./install.mjs
echo ""
read -r -p "按回车键关闭窗口..."
