FROM dxflrs/garage:v2.6.0@sha256:4b5a318fc9fe2fbec5d3af590eeafe05d83492e6411266fa0b9e215c20264013 AS garage
FROM alpine:3.23
COPY --from=garage /garage /usr/local/bin/garage
COPY start.sh /start.sh
RUN mkdir /state /credentials && chown 1000:1000 /state /credentials && chmod 700 /state /credentials
USER 1000:1000
CMD ["sh", "/start.sh"]
