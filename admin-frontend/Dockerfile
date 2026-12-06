FROM nginx:alpine
COPY dist /usr/share/nginx/html/admin/
COPY tenant-dist /usr/share/nginx/html/tenant/
COPY marketing-out /usr/share/nginx/html/marketing/
COPY nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
